---
title: "esp32s3_hmi43v3_factory_app — Application d'usine / de récupération"
---

# esp32s3_hmi43v3_factory_app — Application d'usine / de récupération

## Introduction

`esp32s3_hmi43v3_factory_app` est un firmware de récupération autonome destiné à la
carte ESP32-S3 HMI 4.3" v3. Il occupe la partition OTA `factory` et s'exécute
lorsque le firmware principal du boîtier de commande déclenche un démarrage en mode
récupération au moyen de la commande logicielle `[ESP444]FACTORY`. L'application
fournit un menu navigable au tactile qui peut démarrer n'importe quel slot OTA,
flasher un nouveau firmware depuis une carte SD et mettre à jour la partition de
ressources UI — le tout sans nécessiter de connexion à un PC.

Cette carte n'a **aucun bouton physique, aucun encodeur rotatif et aucun buzzer**.
Chaque action de navigation est effectuée au moyen de trois icônes virtuelles à
l'écran, affichées dans une barre d'indices fixe en bas de l'affichage et pilotées
par le contrôleur tactile capacitif FT5x06. Le code des pilotes matériels des
boutons, de l'encodeur et du buzzer est conservé tel quel des cartes sœurs (voir
[pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)) et devient
inerte (no-op) proprement lorsque toutes les broches valent `GPIO_NUM_NC`.

---

## Aperçu des modules

| Propriété | Valeur |
|---|---|
| MCU cible | ESP32-S3 |
| Contrôleur d'affichage | RM68120, bus i80 16 bits (8080 parallèle) |
| Orientation du panneau physique | 480 × 272 paysage |
| Canvas logique (pivoté de 90° dans le boîtier) | 272 × 480 portrait |
| Contrôleur tactile | FT5x06 (I2C) |
| Extenseur d'E/S | TCA9554 (I2C) — activation du rétroéclairage, réinitialisation du tactile |
| Boutons physiques | **Aucun** (tous `GPIO_NUM_NC`) |
| Encodeur rotatif | **Aucun** (tous `GPIO_NUM_NC`) |
| Buzzer | **Aucun** (`GPIO_NUM_NC`) |
| Interface carte SD | SPI (`SD_SPI_HOST`) |
| Entrée en récupération | Déclenchement logiciel uniquement (commande `[ESP444]FACTORY` du firmware principal) |
| Hook de bootloader personnalisé | **Aucun** — `ENABLE_CUSTOM_BOOT_LOADER` est désactivé |
| Auteur de la sauvegarde OTA | Firmware principal (`esp444.cpp`) |
| Fonctionnalité de debug par instantané | Facultative (`ENABLE_SNAPSHOT`), déclenchement par GPIO0 |

---

## Architecture

```mermaid
graph TD
    subgraph "Firmware principal (quelle que soit la cible)"
        ESP444["Commande [ESP444]FACTORY\n(esp444.cpp)"]
        BACKUP["Sauvegarde de otadata → 0xB000\n(esp_flash_write)"]
        SETBOOT["Partition de démarrage → factory\n(esp_ota_set_boot_partition)"]
    end

    subgraph "Partition Factory - esp32s3_hmi43v3_factory_app"
        APPMAIN["app_main()"]
        RESTORE["restore_otadata_from_backup()\nLit 0xB000, réécrit 0x10000\nEfface le secteur de sauvegarde"]
        HW_INIT["Initialisation matérielle\n(I2C → TCA9554 → RM68120 → GFX → Touch)"]
        MENU["Menu de récupération\ndraw_menu()"]
        INPUT["Boucle d'entrée\n(tactile / encodeur / boutons)"]

        subgraph "Actions"
            BOOT["action_boot_partition(label)\nesp_ota_set_boot_partition + redémarrage"]
            FWFLASH["action_sd_update(label)\nSD → API OTA → redémarrage"]
            RESFLASH["action_sd_update_res()\nSD → esp_partition_write → redémarrage"]
        end
    end

    ESP444 --> BACKUP --> SETBOOT --> APPMAIN
    APPMAIN --> RESTORE
    RESTORE --> HW_INIT
    HW_INIT --> MENU
    MENU --> INPUT
    INPUT --> BOOT
    INPUT --> FWFLASH
    INPUT --> RESFLASH
```

---

## Référence des composants

```mermaid
graph LR
    subgraph "Source de l'application Factory  boards/esp32s3_hmi43v3/Factory/main/"
        MAIN["main.c\nMenu de récupération, UI, actions"]
        GFX["gfx.c\nBibliothèque graphique simple"]
        RM68120C["rm68120.c\nEnveloppe du pilote RM68120"]
        TOUCH["touch.c / touch.h\nPilote FT5x06 en interrogation"]
        BTN["buttons.c\nPilote de boutons GPIO - NC sur cette carte"]
        ENC["encoder.c\nPilote d'encodeur PCNT - NC sur cette carte"]
        BUZ["buzzer.c\nBuzzer bit-bang - NC sur cette carte"]
        SD["sdcard.c\nMontage/démontage SD en SPI"]
        LOG["factory_log.h\nVerrou de log à la compilation"]
    end

    subgraph "Pilotes matériels partagés"
        RM68120_DRV["disp_rm68120\nvoir display_drivers_i80.md"]
        FT5X06_DRV["touch_ft5x06\nvoir touch_drivers.md"]
        TCA9554_DRV["io_tca9554\nvoir io_expander_drivers.md"]
        I2C_BUS["bus_i2c\nvoir communication_bus_drivers.md"]
    end

    subgraph "Outils  Factory/tools/"
        FLASH_ALL["flash_all.py\n--recovery / --full / --fw"]
        FLASH_FACT["flash_factory.py\nPartition Factory uniquement"]
    end

    MAIN --> GFX
    MAIN --> RM68120C
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> RM68120C
    RM68120C --> RM68120_DRV
    TOUCH --> FT5X06_DRV
    TOUCH --> I2C_BUS
    MAIN --> TCA9554_DRV
    MAIN --> I2C_BUS
```

### `main.c` — Cœur de l'application de récupération

Le point d'entrée et l'orchestrateur. Responsabilités :

- Appeler `restore_otadata_from_backup()` avant toute autre opération.
- Initialiser les périphériques dans le bon ordre : bus I2C → TCA9554 → RM68120 → GFX → boutons → encodeur → tactile → buzzer.
- Sonder la carte SD pour `esp3dfw.bin` / `ui_resources.bin` et construire le menu en conséquence.
- Exécuter la boucle d'entrée : les clics de l'encodeur, les boutons physiques (no-op) et les événements tactiles passent tous par `dispatch_button()`.
- Exécuter l'action de menu sélectionnée sur BTN_3 (bouton OK virtuel).

Types et fonctions clés :

| Symbole | Description |
|---|---|
| `menu_item_t` | `{ label, action, color }` — une entrée de menu |
| `restore_otadata_from_backup()` | Lit la sauvegarde en `0xB000`, réécrit `0x10000`, efface le secteur de sauvegarde |
| `boot_partition(label)` | Appelle `esp_ota_set_boot_partition` puis `esp_restart` |
| `probe_sd_files()` | Monte la SD, vérifie la présence de `esp3dfw.bin` et `ui_resources.bin`, démonte |
| `draw_menu()` | Redessin complet de l'écran : en-tête, informations sur la partition active, indicateurs SD, tous les éléments, pied de page, barre d'indices |
| `draw_menu_item(index)` | Redessine un seul élément ; dessine un cadre de surbrillance lorsqu'il est sélectionné |
| `menu_move(direction)` | Fait tourner l'index de sélection et redessine les deux éléments concernés |
| `dispatch_button(btn)` | Aiguille BTN_1→haut, BTN_2→bas, BTN_3→exécuter |
| `touch_hint_hit_test(x, y)` | Assigne un point tactile à BTN_1/2/3 à l'aide des points médians entre les icônes (et non des tiers de l'écran) |
| `draw_button_hints()` | Dessine les trois icônes circulaires dans la barre d'indices inférieure |
| `draw_button_hint_pressed(btn)` | Recolore brièvement une icône pour le retour visuel de l'appui tactile |
| `show_status(msg, color)` | Écrit un message dans la zone de pied de page |
| `clear_status()` | Restaure le pied de page par défaut « Power off to cancel » |
| `draw_progress(percent)` | Affiche une barre de progression et un libellé de pourcentage pendant le flashage |
| `action_boot_partition(label)` | Démarre la partition nommée ; affiche une erreur si elle n'est pas trouvée |
| `action_sd_update(label)` | Flashe `esp3dfw.bin` vers la partition OTA nommée |
| `action_sd_update_res()` | Flashe `ui_resources.bin` vers la partition de données `ui_resources` |
| `snapshot_take()` | Debug : capture le redessin plein écran vers la SD sous forme de fichier `.raw` |
| `snapshot_check()` | Interroge GPIO0 et appelle `snapshot_take()` lors d'un appui |

---

### `gfx.c` — Bibliothèque graphique

Une couche de dessin logicielle minimale qui traite une **ligne de balayage
horizontale** à la fois à l'aide d'un tableau statique `line_buf[SCREEN_WIDTH]`.
Aucune allocation dans le tas ; toutes les opérations écrivent dans `line_buf` et
sont vidées via `gfx_flush()`.

**Encodage des pixels** : chaque pixel est stocké en **RGB565 big-endian**
(convention SPI : `swapped = (color >> 8) | (color << 8)`). L'enveloppe `rm68120.c`
rétablit l'endianness native en inversant les octets avant l'envoi au contrôleur
d'affichage. Cette convention est partagée par le `gfx.c` de toutes les cartes ;
l'enveloppe d'affichage propre à chaque carte est responsable de l'annulation de
l'inversion.

| Fonction | Description |
|---|---|
| `gfx_init()` | No-op ; réserve l'extensibilité |
| `gfx_clear(color)` | Remplit l'écran ligne par ligne |
| `gfx_hline(x, y, w, color)` | Ligne horizontale ; découpée aux limites de l'écran |
| `gfx_vline(x, y, h, color)` | Ligne verticale ; un appel `gfx_flush()` par pixel |
| `gfx_rect(x, y, w, h, color)` | Contour à quatre côtés au moyen de quatre appels de ligne |
| `gfx_fill_rect(x, y, w, h, color)` | Rectangle rempli, rangée par rangée |
| `gfx_draw_char(x, y, c, fg, bg)` | Glyphe bitmap 12×24 issu de la table intégrée `font12x24` |
| `gfx_draw_string(x, y, str, fg, bg)` | Appelle `gfx_draw_char` pour chaque caractère ; s'arrête au bord de l'écran |
| `gfx_flush(x0,y0,x1,y1,data,count)` | **Interne** : appelle `rm68120_flush` et éventuellement `snap_write` |
| `gfx_snapshot_begin(filepath)` | Ouvre le fichier `.raw`, écrit un en-tête de 8 octets, pré-remplit en noir |
| `gfx_snapshot_end()` | Ferme le fichier `.raw` |
| `gfx_snapshot_is_capturing()` | Renvoie `true` tant qu'un fichier d'instantané est ouvert |
| `snap_write(...)` | Rétablit l'endianness native des pixels big-endian, se positionne à l'offset du pixel, écrit |

---

### `rm68120.c` — Enveloppe du pilote d'affichage RM68120

Enveloppe le composant partagé `disp_rm68120` (voir
[display_drivers_i80.md](display_drivers_i80.md)) avec la logique de
synchronisation requise par le modèle de dessin synchrone de l'application
d'usine.

Le bus i80 du RM68120 utilise des **transferts asynchrones** :
`esp_lcd_panel_draw_bitmap()` met le transfert en file et retourne immédiatement ;
le rappel d'ISR se déclenche une fois le transfert terminé. L'application d'usine
ne doit pas écraser le tampon partagé `scratch[]` avant la fin du transfert
précédent.

La **synchronisation** utilise un sémaphore binaire fourni à l'avance :

```
Init:             xSemaphoreGive(s_flush_done_sem)      ← pre-given; first flush proceeds immediately
rm68120_flush():
  1.              xSemaphoreTake(s_flush_done_sem)       ← block until previous done
  2.              byte-swap pixels into scratch[]
  3.              esp_lcd_panel_draw_bitmap(...)          ← queue new transfer
rm68120_flush_ready_cb() [ISR, IRAM_ATTR]:
                  xSemaphoreGiveFromISR(s_flush_done_sem) ← unblock next flush
```

Il s'agit de l'équivalent, dans l'application d'usine, du motif
`i80_flush_ready_cb()` → `lv_display_flush_ready()` orienté LVGL du BSP (voir
[esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)).

La chaîne de rappels d'ISR :

```
ESP-LCD i80 transfer done
  → disp_rm68120_notify_flush_ready()   (internal, registered with esp-lcd)
    → rm68120_flush_ready_cb()          (factory app, passed as user_ctx)
      → xSemaphoreGiveFromISR()
```

**Inversion des octets** : `gfx.c` produit du RGB565 big-endian; le panneau i80
nécessite l'endianness native. `rm68120_flush()` rétablit l'ordre natif dans un
tampon statique `scratch[SCREEN_WIDTH]` (aucune allocation dans le tas) avant
d'appeler `esp_lcd_panel_draw_bitmap()`. Le nombre de pixels est borné à
`SCREEN_WIDTH` par mesure de sécurité.

| Symbole | Description |
|---|---|
| `rm68120_init()` | Crée le sémaphore (fourni à l'avance), appelle `disp_rm68120_configure()`, récupère la poignée du panneau |
| `rm68120_flush_ready_cb()` (IRAM_ATTR) | ISR : libère `s_flush_done_sem` avec `portYIELD_FROM_ISR` |
| `rm68120_flush(x0,y0,x1,y1,data,len)` | Prend le sémaphore, inverse les octets dans `scratch[]`, appelle `esp_lcd_panel_draw_bitmap()` |

---

### `touch.c` / `touch.h` — Pilote tactile FT5x06

Enveloppe légère du composant partagé `touch_ft5x06` (voir
[touch_drivers.md](touch_drivers.md)).

**Particularités notables pour cette carte** :

- Les valeurs maximales x/y auto-détectées du FT5x06 sont **peu fiables sur ce
  matériel**. On utilise à la place les valeurs codées en dur `TOUCH_X_MAX` et
  `TOUCH_Y_MAX` provenant de `hw_config.h`.
- Le bus I2C est déjà actif lorsque `touch_init()` s'exécute (l'initialisation du
  TCA9554 dans `app_main()` l'active d'abord). `bus_i2c_init()` à l'intérieur de
  `touch_init()` est idempotent et renvoie `ESP_OK` sans réinitialiser.
- La broche de réinitialisation du tactile passe par l'extenseur d'E/S TCA9554. Le
  masque `initial_output` du TCA9554 libère la réinitialisation avant l'appel de
  `touch_init()`, si bien que le FT5x06 est déjà hors réinitialisation lorsque le
  pilote le configure.

```c
typedef struct {
    bool     pressed;
    int16_t  x;   /* screen pixel column  (0 … SCREEN_WIDTH-1)  */
    int16_t  y;   /* screen pixel row     (0 … SCREEN_HEIGHT-1) */
} touch_point_t;
```

Mappage des coordonnées appliqué dans `touch_read()` :

```
x_screen = data.x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
y_screen = data.y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

---

### `buttons.c` — Pilote de boutons

Met en œuvre `buttons_init()`, `button_is_pressed()` et `button_wait_press()`.
Sur cette carte, chaque broche de bouton vaut `GPIO_NUM_NC` ; `buttons_init()`
calcule un masque de broches nul et retourne sans toucher au matériel GPIO.
`button_wait_press(100 ms)` est appelé à chaque itération de la boucle principale
et renvoie toujours `BTN_NONE`, de sorte que `dispatch_button` reste inerte. Le
code est conservé tel quel des cartes sœurs pour des raisons de portabilité.

La fonction utilitaire `pin_bit()` convertit un `gpio_num_t` à l'exécution à l'aide de `GPIO_IS_VALID_GPIO()` afin d'éviter un comportement indéfini causé par un décalage négatif sur `GPIO_NUM_NC` (qui vaut `-1`).

L'utilitaire `pin_bit()` convertit un `gpio_num_t` à l'exécution à l'aide de
`GPIO_IS_VALID_GPIO()` afin d'éviter un comportement indéfini provoqué par un
décalage négatif sur `GPIO_NUM_NC` (qui vaut `-1`).

---

### `buzzer.c` — pilote du buzzer

Buzzer à onde carrée en bit-bang (2 700 Hz, 40 ms). Même technique que le
`beep_short()` du bootloader personnalisé de pibot_pendant_v1_0 (voir
[pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)). Sur
cette carte, `BUZZER_PIN` vaut `GPIO_NUM_NC` ; `buzzer_init()` comme
`buzzer_beep_short()` vérifient `GPIO_IS_VALID_GPIO(BUZZER_PIN)` et retournent
immédiatement.

---

### `encoder.c` — pilote d'encodeur rotatif

Décodeur quadrature basé sur PCNT (100 crans, `PULSES_PER_DETENT = 4`, filtre
anti-rebond de 1 000 ns). Sur cette carte, `ENCODER_A_PIN` et `ENCODER_B_PIN`
valent `GPIO_NUM_NC` ; `encoder_init()` le détecte et retourne `ESP_OK` sans
toucher au périphérique PCNT. `encoder_read()` vérifie `s_initialized` et
retourne toujours `0`. Dans la boucle principale : sens horaire →
`menu_move(-1)` (haut), sens antihoraire → `menu_move(+1)` (bas).

---

### `sdcard.c` — pilote de carte SD

Carte SD en mode SPI via `esp_vfs_fat_sdspi_mount()` d'ESP-IDF.

| Décision de conception | Détail |
|---|---|
| Montage idempotent | la garde `card != NULL` évite un double montage |
| Cycle de vie du bus SPI | initialisé une seule fois (garde `spi_bus_inited`) ; **jamais libéré** au démontage — la libération peut gêner le SPI du TFT ; réutilisé au remontage |
| Point de montage | `/sdcard` |
| Nombre maximal de fichiers ouverts | 4 |
| Formatage en cas d'échec | `false` — l'application d'usine ne formate jamais une carte |

---

### `factory_log.h` — porte de log

Porte de niveau de log à la compilation, indépendante de `sdkconfig` :

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` est défini par `ENABLE_FACTORY_DEBUG_LOG` dans
`Factory/CMakeLists.txt`. Les avertissements et les erreurs (`ESP_LOGW` /
`ESP_LOGE`) sont toujours actifs, indépendamment de cette porte.

`factory_log_silence_sd_stack()` met en silence huit balises de log des pilotes
SD/FAT d'ESP-IDF à l'exécution (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`,
`sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`). C'est nécessaire
dans les builds de debug où le plafond de log de sdkconfig est relevé à `INFO` :
sans cela, la pile SD sature l'UART de messages internes qui ne servent à rien
pour déboguer l'application d'usine.

---

## Système d'affichage

```mermaid
flowchart TD
    APP["main.c\ndraw_menu / draw_progress / draw_flashing_screen"]
    GFX["gfx.c\ngfx_hline / gfx_fill_rect / gfx_draw_string\nRGB565 big-endian dans line_buf"]
    RM["rm68120.c  rm68120_flush()\n1. xSemaphoreTake\n2. échange d'octets big-endian → natif dans scratch[]\n3. esp_lcd_panel_draw_bitmap()"]
    ISR["rm68120_flush_ready_cb()  ISR\nxSemaphoreGiveFromISR"]
    DRV["composant disp_rm68120\n(display_drivers_i80)"]
    HW["Panneau RM68120\nbus parallèle i80 16 bits\nRGB565 natif"]

    APP --> GFX
    GFX -->|"gfx_flush()"| RM
    RM --> DRV
    DRV --> HW
    HW -->|"interruption de fin de transfert"| DRV
    DRV -->|"disp_rm68120_notify_flush_ready()"| ISR
    ISR -->|"libération du sémaphore"| RM
```

### Convention d'endianness des pixels

```
gfx.c layer     big-endian     (color >> 8) | (color << 8)
rm68120.c        un-swap        (v >> 8) | (v << 8)  into scratch[]
Panel            native RGB565  transmitted on i80 bus
```

### Résolution physique et logique

Le panneau RM68120 mesure physiquement 480 × 272 (paysage). Le boîtier de
commande le monte tourné de 90°, de sorte que le canvas logique de l'application
d'usine est de **272 de large × 480 de haut** (portrait). Toutes les constantes
de mise en page (`SCREEN_WIDTH`, `SCREEN_HEIGHT`, `MENU_START_Y`, etc.) dans
`hw_config.h` reflètent les dimensions **logiques** en portrait. Le pilote
RM68120 est configuré avec `DISP_RM68120_ORIENTATION_LANDSCAPE`, qui gère la
rotation physique.

---

## Système d'entrée

Cette carte est **tactile uniquement**. Les trois icônes de navigation virtuelles
affichées dans la barre d'indices inférieure agissent comme BTN_1 (▲ haut),
BTN_2 (▼ bas) et BTN_3 (✔ valider).

```mermaid
flowchart LR
    TC["FT5x06\nI2C via le bus partagé"]
    TR["touch_read()\nmise à l'échelle → pixels écran"]
    EDGE{"front montant ?\nflag touch_was_pressed"}
    HT["touch_hint_hit_test(x, y)\nBTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    FB["Retour visuel\ndraw_button_hint_pressed(vbtn)\ndélai de 80 ms\ndraw_button_hints()"]
    DB["dispatch_button(vbtn)\nBTN_1 → menu_move(-1)\nBTN_2 → menu_move(+1)\nBTN_3 → execute_selected_action()"]

    TC --> TR --> EDGE
    EDGE -->|"nouvel appui"| HT --> FB --> DB
    EDGE -->|"maintenu / relâché"| TC
```

### Détection des zones tactiles

Les trois centres d'icônes se situent à des positions horizontales fixes :

```
BTN_HINT_CX1 = SCREEN_WIDTH/2 - 100    ▲  Up
BTN_HINT_CX2 = SCREEN_WIDTH/2          ▼  Down
BTN_HINT_CX3 = SCREEN_WIDTH/2 + 100    ✔  OK / Select
```

Les zones de détection utilisent les **points milieux entre les centres
d'icônes**, et non des tiers de la largeur de l'écran. Sur un canvas de 272 px de
large, les icônes occupent environ les 200 px centraux ; un partage en tiers
attribuerait des zones incorrectes à BTN_1 et BTN_3.

```
x < (CX1+CX2)/2   →  BTN_1
x < (CX2+CX3)/2   →  BTN_2
x ≥ (CX2+CX3)/2   →  BTN_3
```

Un drapeau `touch_was_pressed` empêche les déclenchements répétés sur un toucher
maintenu ; `dispatch_button` ne s'active que sur le **front montant** de chaque
appui.

---

## Entrée en mode récupération et sauvegarde / restauration OTA

### Comparaison des chemins d'entrée

| Cartes avec boutons physiques | esp32s3_hmi43v3 |
|---|---|
| Le bootloader personnalisé (`hooks.c`) sauvegarde et efface otadata au démarrage lorsque le bouton est maintenu | Pas de bootloader personnalisé |
| La partition de récupération démarre lorsque otadata est effacée | Récupération déclenchée par la commande `[ESP444]FACTORY` du firmware principal |
| Sauvegarde écrite par le bootloader (`esp_rom_spiflash_write`) | Sauvegarde écrite par le firmware principal (`esp444.cpp`, `esp_flash_write`) |

Voir [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) pour
les détails de la sauvegarde côté bootloader.

### Organisation du secteur de sauvegarde (offset flash `0xB000`, secteur de 4 KB)

```
Offset  Size  Content
0x00    32    entry1 — first OTA data record
0x20    32    entry2 — second OTA data record
0x40     4    magic  — 0xAA55AA55 (confirms valid backup)
0x44    …    0xFF padding
```

Le secteur de sauvegarde se situe entre la fin du bootloader et la table de
partitions (`0xC000`), ce qui correspond à un espace sans partition dans toutes
les organisations de flash prises en charge.

### Déroulement de `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A["Lire magic depuis 0xB040"]
    B{magic == 0xAA55AA55?}
    C["Aucune sauvegarde trouvée\nreturn false"]
    D["Lire entry1 depuis 0xB000\nLire entry2 depuis 0xB020"]
    E{"Les deux entrées\nsont toutes à 0xFF ?"}
    F["otadata vide - restauration ignorée"]
    G["Effacer le secteur otadata 0x10000\nEffacer le secteur otadata 0x11000"]
    H["Écrire entry1 → 0x10000\nÉcrire entry2 → 0x11000"]
    I["Effacer le secteur de sauvegarde 0xB000\n(empêche une nouvelle restauration au prochain démarrage)"]
    J["return true"]

    A --> B
    B -->|Non| C
    B -->|Oui| D --> E
    E -->|Oui| F --> I
    E -->|Non| G --> H --> I
    I --> J
```

> **Prérequis sdkconfig** : le sdkconfig de l'application d'usine doit définir
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. `esp_flash_erase_region(NULL,
> 0xB000, …)` cible une adresse située sous la première partition; ESP-IDF
> interrompt l'exécution par défaut pour de telles adresses. C'est volontaire —
> l'application d'usine est un outil de récupération privilégié qui gère la flash
> directement.

---

## Menu de récupération

```mermaid
stateDiagram-v2
    [*] --> DrawMenu : app_main() terminé
    DrawMenu --> Idle : draw_menu() - rendu plein écran

    state Idle {
        [*] --> WaitInput
        WaitInput --> MoveUp   : BTN_1 ou encodeur sens horaire
        WaitInput --> MoveDown : BTN_2 ou encodeur sens antihoraire
        WaitInput --> Execute  : BTN_3
        MoveUp   --> WaitInput : menu_move(-1) + redessin de deux éléments
        MoveDown --> WaitInput : menu_move(+1) + redessin de deux éléments
    }

    Execute --> BootPartition  : "Boot app0/app1" sélectionné
    Execute --> FlashFirmware  : "SD → app0/app1" sélectionné
    Execute --> FlashResources : "SD → resources" sélectionné

    BootPartition  --> [*]      : esp_restart()
    FlashFirmware  --> [*]      : succès → esp_restart() après 2 s
    FlashFirmware  --> DrawMenu : échec → délai de 3 s, redessin
    FlashResources --> [*]      : succès → esp_restart() après 2 s
    FlashResources --> DrawMenu : échec → délai de 3 s, redessin
```

### Éléments du menu

Les éléments sont construits dynamiquement au démarrage en fonction des
partitions détectées et du contenu de la carte SD :

| Libellé | Enum d'action | Couleur | Condition |
|---|---|---|---|
| Boot app0 | `MENU_ACTION_BOOT_APP0` | Blanc | Toujours |
| Boot app1 | `MENU_ACTION_BOOT_APP1` | Blanc | Seulement si la partition `app1` existe |
| SD → app0 | `MENU_ACTION_SD_UPDATE_APP0` | Vert | Toujours (carte SD sondée à l'exécution) |
| SD → app1 | `MENU_ACTION_SD_UPDATE_APP1` | Vert | Seulement si la partition `app1` existe |
| SD → resources | `MENU_ACTION_SD_UPDATE_RES` | Cyan | Toujours |

L'élément sélectionné est mis en évidence par un cadre bleu foncé
(`MENU_HIGHLIGHT`) et un texte bleu clair (`MENU_HIGHLIGHT_TXT`). Tous les autres
éléments utilisent la `color` qui leur est assignée.

### Disposition de l'écran (canvas logique de 272 × 480 en portrait)

```
┌──────────────────────────────────────────┐  y=0
│  Recovery vX.Y.Z              (header)   │  y=13
├──────────────────────────────────────────┤  y=40
│  Active: app0 (default)  SD: FW RES      │  y=45–68
├──────────────────────────────────────────┤  y=88
│  ┌──────────────────────────────────┐    │  MENU_START_Y=94
│  │  Boot app0    ← selected, blue  │    │  MENU_ITEM_H=34
│  ├──────────────────────────────────┤    │
│  │  SD → app0                      │    │
│  ├──────────────────────────────────┤    │
│  │  SD → resources                 │    │
│  └──────────────────────────────────┘    │
├──────────────────────────────────────────┤  STATUS_Y
│  Power off to cancel  (or status msg)    │  footer zone
├──────────────────────────────────────────┤  BTN_HINT_BASE_Y
│   (▲ BTN_1)  (▼ BTN_2)  (✔ BTN_3)      │  hint bar (BTN_HINT_H px)
└──────────────────────────────────────────┘  SCREEN_HEIGHT=480
     CX1=36      CX2=136     CX3=236        (SCREEN_WIDTH=272)
```

---

## Opérations de flashage

### Flashage du firmware — `action_sd_update(label)`

```mermaid
sequenceDiagram
    participant APP as app_main
    participant SD  as sdcard
    participant OTA as ESP-IDF OTA API
    participant GFX as gfx / rm68120

    APP->>SD:  sdcard_mount()
    SD-->>APP: ESP_OK
    APP->>SD:  fopen("/sdcard/esp3dfw.bin")
    APP->>GFX: draw_flashing_screen()
    APP->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop lire des blocs de 1 KB jusqu'à EOF
        APP->>SD:  fread(buf, 1, 1024, fw_file)
        APP->>OTA: esp_ota_write(handle, buf, read_len)
        APP->>GFX: draw_progress(percent)
    end
    APP->>OTA: esp_ota_end(handle)
    APP->>OTA: esp_ota_set_boot_partition(update_part)
    APP->>SD:  rename("esp3dfw.bin" → "esp3dfw.ok")
    APP->>SD:  sdcard_unmount()
    APP->>GFX: draw_result(true, "Success! Rebooting...")
    APP->>APP: vTaskDelay(2 s) → esp_restart()
```

En cas d'échec, la handle OTA est annulée via `esp_ota_abort()`, le fichier est
renommé en `esp3dfw.bad` et le menu est redessiné après un délai de 3 s.

### Flashage des ressources — `action_sd_update_res()`

Utilise `esp_partition_erase_range()` + `esp_partition_write()` au lieu de l'API
OTA (la partition `ui_resources` a le type `DATA`, et non `APP`).

| Étape | Détail |
|---|---|
| Localisation de la partition | `esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")` |
| Vérification de la variante | Les 16 premiers octets sont lus et journalisés : magic `ESP3` + une chaîne de variante de 12 caractères |
| Effacement | `esp_partition_erase_range(res_part, 0, res_part->size)` |
| Écriture | `esp_partition_write(res_part, offset, buf, len)` par blocs de 1 KB |
| Renommage en cas de succès | `ui_resources.bin` → `ui_resources.ok` |
| Renommage en cas d'échec | `ui_resources.bin` → `ui_resources.bad` |

---

## Système d'instantané (debug, `ENABLE_SNAPSHOT`)

Lorsqu'il est compilé, GPIO0 (le bouton BOOT intégré) sert de déclencheur
d'instantané. `snapshot_check()` est interrogé en début de chaque itération de la
boucle principale et pendant les mises à jour de progression du flashage.

```mermaid
flowchart TD
    POLL["snapshot_check()\napelé dans la boucle principale + pendant le flashage"]
    GPIO{"GPIO0 == 0?"}
    DEB["vTaskDelay(50 ms) + revérification"]
    STILL{"toujours à 0 ?"}
    MOUNT["sdcard_mount()"]
    NUM["snap_find_next_number()\nrecherche /sdcard/snap000.raw … snap999.raw"]
    OPEN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nécrire un en-tête de 8 octets + pré-remplir en noir"]
    REDRAW["Redessin complet de l'écran\ndraw_menu()  OU  draw_flashing_screen + draw_progress()"]
    CLOSE["gfx_snapshot_end()\nfclose + incrémentation du compteur"]
    WAIT["Attente du relâchement de GPIO0 + rebond de 50 ms"]

    POLL --> GPIO
    GPIO -->|Non| POLL
    GPIO -->|Oui| DEB --> STILL
    STILL -->|Non| POLL
    STILL -->|Oui| MOUNT --> NUM --> OPEN --> REDRAW --> CLOSE --> WAIT --> POLL
```

### Format brut du fichier

```
Offset   Size      Content
0        4 bytes   uint32_t width  (little-endian) = SCREEN_WIDTH
4        4 bytes   uint32_t height (little-endian) = SCREEN_HEIGHT
8        W×H×2     Native RGB565 pixels, row-major
```

Taille totale pour 272 × 480 : `8 + 272 × 480 × 2 = 261,128 bytes`.

`snap_write()` repasse du big-endian (convention SPI utilisée par `gfx.c`) vers
l'endianness native avant l'écriture, afin que le fichier contienne un vrai RGB565
décodable sans traitement supplémentaire.

Voir [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) pour la
référence complète du pipeline de snapshot.

---

## Séquence d'initialisation

```mermaid
flowchart TD
    START["app_main()"]
    SILENCE["factory_log_silence_sd_stack()"]
    RESTORE["restore_otadata_from_backup()"]
    I2C["bus_i2c_init(TOUCH_I2C_PORT_IDX, SDA, SCL, freq)"]
    TCA["io_tca9554_configure()\ndirection_mask + initial_output\n→ rétroéclairage ON, RST tactile relâché"]
    DISP["rm68120_init()\ncréation du sémaphore → disp_rm68120_configure()\n→ récupération de la poignée du panneau"]
    GFX["gfx_init()  (aucune action)"]
    BTN["buttons_init()  - aucune action (toutes les broches NC)"]
    ENC["encoder_init()  - aucune action (toutes les broches NC)"]
    TOUCH["touch_init()\nbus_i2c_init (idempotent) → touch_ft5x06_configure()"]
    BUZ["buzzer_init()   - aucune action (broche NC)"]
    PART["Détection de la partition app1\n(esp_partition_find_first)"]
    PROBE["probe_sd_files()\nMontage de la SD, vérification de esp3dfw.bin + ui_resources.bin"]
    BUILD["Construction de menu_items[]"]
    MENU["draw_menu()"]
    SNAP["(ENABLE_SNAPSHOT)\ngpio_config(GPIO_NUM_0)"]
    LOOP["Boucle d'entrée principale"]

    START --> SILENCE --> RESTORE --> I2C --> TCA --> DISP --> GFX
    GFX --> BTN --> ENC --> TOUCH --> BUZ --> PART --> PROBE --> BUILD --> MENU --> SNAP --> LOOP
```

> **Contrainte de séquence** : le TCA9554 doit être initialisé avant `rm68120_init()`
> (l'activation du rétroéclairage se trouve dans le registre `initial_output` de l'expander)
> et avant `touch_init()` (la réinitialisation du tactile passe également par l'expander). Le bus
> I2C partagé doit donc être actif avant les deux.

---

## Outils de flash

### `flash_all.py`

Outil de flash multi-modes utilisant `esptool` via un subprocess Python.

| Mode | Fichiers flashés | Cas d'usage |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | Provisionnement initial de la carte |
| `--full --fw <bin>` | bootloader + partitions + factory + firmware | Configuration complète de la factory |
| `--fw <bin>` | firmware uniquement (app0 à `0x20000`) | Itérations de développement |

Tous les modes :
- Détection automatique du port série à partir des descripteurs `CP210x`, `CH340`, `CH910`, `FTDI` ou `USB Serial` ; repli sur le premier port disponible.
- Détection automatique de l'offset de la partition factory depuis `partitions*.csv` (repli sur `0x7A0000`).
- Les fichiers proviennent par défaut du sous-répertoire `installer/`.
- Offsets fixes : bootloader `0x1000`, table de partitions `0xC000`, app0 `0x20000`.

### `flash_factory.py`

Outil à usage unique pour flasher uniquement la partition factory, utile lorsqu'on
itère sur l'app de recovery sans refletter le bootloader ni le firmware.

- Détecte automatiquement l'offset factory depuis le CSV de partitions (même logique de recherche dans le CSV que `flash_all.py`).
- `--offset` remplace la détection automatique.
- Par défaut : `installer/factory.bin`.
- `--port`, `--baud`, `--bin` remplacent les valeurs par défaut de la détection automatique.

---

## Différences clés avec les autres apps factory

| Fonctionnalité | **esp32s3_hmi43v3** | pibot_pendant_v1_0 | esp32_3248s035r |
|---|---|---|---|
| Bus d'affichage | Parallèle i80 16 bits (RM68120) | SPI (ILI9341) | SPI (ST7796) |
| Fichier du pilote d'affichage | `rm68120.c` | `ili9341.c` | `st7796.c` |
| Synchronisation du flush | Sémaphore binaire — i80 asynchrone | SPI synchrone | SPI synchrone |
| Contrôleur tactile | FT5x06 (I2C, capacitif) | XPT2046 (SPI, résistif) | XPT2046 (SPI, résistif) |
| Max x/y du tactile | **Fixe** (la détection automatique donne des valeurs aberrantes) | Lu depuis la puce | Calibré |
| Expander E/S | TCA9554 — rétroéclairage + RST tactile | Aucun | Aucun |
| Boutons physiques | **Aucun** (tous en `GPIO_NUM_NC`) | 3 × GPIO | 3 × GPIO |
| Encodeur rotatif | **Aucun** (tous en `GPIO_NUM_NC`) | Encodeur PCNT | Encodeur PCNT |
| Buzzer | **Aucun** (`GPIO_NUM_NC`) | GPIO bit-bang | GPIO bit-bang |
| Bootloader personnalisé | **Non** | Oui — sauvegarde + efface otadata | Oui |
| Accès au recovery | Logiciel `[ESP444]FACTORY` uniquement | Bouton maintenu au démarrage | Bouton maintenu au démarrage |
| Auteur de la sauvegarde OTA | Firmware principal (`esp444.cpp`) | Bootloader personnalisé (`hooks.c`) | Bootloader personnalisé (`hooks.c`) |

---

## Documentation associée

| Document | Pertinence |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP `board_init.c` — même pile RM68120 + FT5x06 + TCA9554 utilisée par le firmware principal |
| [esp32s3_hmi43v3_build.md](esp32s3_hmi43v3_build_scripts.md) | Scripts de build de la variante pour cette carte |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implémentation sœur avec boutons physiques, encodeur, buzzer et bootloader personnalisé |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook de bootloader personnalisé qui effectue la sauvegarde otadata que cette carte omet |
| [display_drivers_i80.md](display_drivers_i80.md) | Composant partagé `disp_rm68120` encapsulé par `rm68120.c` |
| [touch_drivers.md](touch_drivers.md) | Composant partagé `touch_ft5x06` encapsulé par `touch.c` |
| [io_expander_drivers.md](io_expanders.md) | Composant `io_tca9554` utilisé pour l'activation du rétroéclairage et la réinitialisation du tactile |
| [docs/Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Conception générale de l'app factory ; patrons partagés par toutes les cartes |
| [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Référence du pipeline de capture de snapshot |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architecture des pilotes SPI vs. parallèle RGB/i80 ; calculs de rotation et d'orientation |
