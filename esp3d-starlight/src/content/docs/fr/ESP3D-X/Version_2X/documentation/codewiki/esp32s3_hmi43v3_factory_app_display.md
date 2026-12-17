---
title: "esp32s3_hmi43v3_factory_app_display"
---

# esp32s3_hmi43v3_factory_app_display

Sous-système d'affichage de l'application de test d'usine pour la carte **ESP32-S3 HMI43V3**. Il fournit une API graphique légère, sans framebuffer (`gfx.c`) ainsi qu'une enveloppe légère spécifique à la carte au-dessus du pilote LCD RM68120 i80-parallèle partagé (`rm68120.c`).

Ce module est l'un des cinq sous-systèmes qui composent [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) :

| Module frère | Rôle |
|---|---|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Logique du menu, actions OTA, appelants de chaque fonction `gfx_*` |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Boutons, encodeur, tactile, buzzer |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Montage/démontage de la carte SD (les fichiers de capture atterrissent ici) |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Outils côté hôte, dont `snap2png.py` pour la conversion des captures |

---

## Architecture

### Position du module dans l'application d'usine

```mermaid
graph TD
    MAIN["factory_app_main\ngfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\nsnapshot_take"]:::external

    subgraph DISPLAY["esp32s3_hmi43v3_factory_app_display"]
        GFX["gfx.c\nCouche d'abstraction graphique"]
        RM["rm68120.c\nEnveloppe du pilote"]
    end

    HW["hardware/drivers_video_i80/disp_rm68120\nComposant RM68120 partagé"]:::external
    PANEL["Panneau LCD RM68120\n(480×272 - i80 16 bits)"]:::hw

    MAIN --> GFX
    GFX --> RM
    RM --> HW
    HW --> PANEL

    SD["Carte SD\n/sdcard/snapXXX.raw"]:::external
    GFX -- "ENABLE_SNAPSHOT\nsnap_write()" --> SD

    classDef external fill:#e8f4fd,stroke:#4a9eca
    classDef hw fill:#fff3cd,stroke:#f0a500
```

### Architecture interne des composants

```mermaid
graph LR
    subgraph GFX_LAYER["gfx.c - API graphique publique"]
        direction TB
        INIT["gfx_init()"]
        CLEAR["gfx_clear()"]
        PRIMITIVES["Primitives\ngfx_hline / gfx_vline\ngfx_rect / gfx_fill_rect"]
        TEXT["Rendu de texte\ngfx_draw_char\ngfx_draw_string\nbitmap font12x24"]
        SNAP["Sous-système de capture\ngfx_snapshot_begin\ngfx_snapshot_end\ngfx_snapshot_is_capturing\n(#ifdef ENABLE_SNAPSHOT)"]
        FLUSH_GFX["static gfx_flush()\nProxy vers RM68120 + fichier de capture"]
    end

    subgraph RM_LAYER["rm68120.c - Enveloppe du pilote d'affichage"]
        direction TB
        RM_INIT["rm68120_init()\nConfigure le bus i80, sémaphore"]
        RM_FLUSH["rm68120_flush()\nInversion des octets + draw_bitmap"]
        RM_CB["rm68120_flush_ready_cb()\nISR - libère le sémaphore"]
        SEM["Sémaphore binaire\ns_flush_done_sem"]
    end

    CLEAR --> FLUSH_GFX
    PRIMITIVES --> FLUSH_GFX
    TEXT --> FLUSH_GFX
    FLUSH_GFX --> RM_FLUSH
    RM_FLUSH --> RM_CB
    RM_CB --> SEM
    SEM --> RM_FLUSH
```

---

## Interface matérielle — bus parallèle i80 (Intel 8080)

La carte HMI43V3 pilote son LCD à travers un **bus parallèle Intel 8080 (i80) 16 bits**, ce qui la distingue architecturalement des écrans SPI utilisés sur d'autres cartes (p. ex. ILI9341 sur le boîtier de commande pibot) et des panneaux RGB parallèles utilisés dans la famille 8048s/8048_touch.

| Propriété | Valeur |
|---|---|
| Contrôleur | Raydium RM68120 |
| Type de bus | Intel 8080 (i80) — 16 bits de large |
| Mode de transfert | Asynchrone / en file DMA |
| Format de pixel | RGB565 (16 bpp) |
| Orientation | Paysage (`DISP_RM68120_ORIENTATION_LANDSCAPE`) |
| Résolution | `SCREEN_WIDTH` × `SCREEN_HEIGHT` (depuis `hw_config.h`) |
| Horloge | `TFT_PCLK_FREQ_HZ` (depuis `hw_config.h`) |
| Broche CS | `TFT_CS_PIN` |
| Broche DC | `TFT_DC_PIN` |
| Broche WR | `TFT_WR_PIN` |
| Broche RST | `TFT_RST_PIN` |
| Broches de données | `TFT_DATA_PIN_0` … `TFT_DATA_PIN_15` (16 lignes) |

### Pourquoi les transferts asynchrones nécessitent un sémaphore

Contrairement au SPI (qui bloque jusqu'à la fin du transfert), les transferts DMA i80 sont **lancés sans attente** — le CPU repart immédiatement et une interruption de fin de transfert se déclenche plus tard. Si un second flush est émis avant que le premier ne soit terminé, le DMA peut encore lire le tampon intermédiaire au moment où il est écrasé.

Le pilote résout ce problème avec un **sémaphore binaire** (`s_flush_done_sem`) :

```mermaid
sequenceDiagram
    participant APP as factory_app_main
    participant GFX as gfx.c
    participant RM as rm68120.c
    participant HW as esp_lcd (DMA)
    participant ISR as i80 ISR

    Note over RM: Init : sémaphore libéré à l'avance (disponible)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(ligne N)
    RM->>RM: xSemaphoreTake() - le premier appel passe immédiatement
    RM->>HW: esp_lcd_panel_draw_bitmap()
    HW-->>RM: retourne (DMA en file)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(ligne N+1)
    RM->>RM: xSemaphoreTake() - BLOQUE jusqu'à la fin du DMA

    ISR->>RM: rm68120_flush_ready_cb()
    RM->>RM: xSemaphoreGiveFromISR()
    RM->>RM: Débloqué, écrit le tampon intermédiaire
    RM->>HW: esp_lcd_panel_draw_bitmap()
```

### Convention d'ordre des octets

Toutes les cartes partagent la même structure de `gfx.c`, et par convention `gfx.c` écrit toujours du **RGB565 big-endian** (ordre réseau/SPI). Le bus i80 du RM68120 attend du **RGB565 natif (little-endian)**. `rm68120_flush()` effectue l'inversion des octets pixel par pixel dans un tampon intermédiaire local avant d'appeler `esp_lcd_panel_draw_bitmap()` :

```c
// Inside rm68120_flush():
uint16_t v = data[i];
scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
```

Cela conserve la portabilité de `gfx.c` entre les familles de cartes tout en isolant la correction spécifique au matériel dans l'enveloppe du pilote.

---

## Référence des composants

### `gfx.c` — couche d'abstraction graphique

`gfx.c` possède le tampon de ligne statique (`line_buf[SCREEN_WIDTH]`) et fournit toute la surface de dessin publique. Il ne fait aucune allocation sur le tas ; tout le rendu se fait ligne par ligne.

#### API publique

| Fonction | Signature | Description |
|---|---|---|
| `gfx_init` | `void gfx_init(void)` | Espace réservé sans effet. La capture est à la demande ; l'initialisation de l'affichage est assurée par `rm68120_init()`. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Remplit tout l'écran avec `color`. Envoie une ligne à la fois via `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Affiche un caractère unique à l'aide de la bitmap intégrée `font12x24` de 12×24 pixels. Les caractères hors de `0x20–0x7E` sont remplacés par `'?'`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Affiche une chaîne terminée par un octet nul de gauche à droite. S'arrête au bord droit de l'écran. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Ligne horizontale. Découpée aux limites de l'écran. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Ligne verticale. Découpée aux limites de l'écran. Envoie un pixel par appel de flush. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Rectangle creux (quatre lignes). |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Rectangle plein. Découpé aux limites de l'écran. Envoie une ligne à la fois via `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | Ouvre un fichier brut et écrit l'en-tête de 8 octets. Retourne `false` si une capture est déjà active ou si le fichier ne peut pas être créé. Compilé uniquement lorsque `ENABLE_SNAPSHOT` est défini. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | Ferme le fichier de capture. Retourne `false` si aucune capture n'était active. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | Retourne `true` tant qu'un fichier de capture est ouvert. |

#### Fonctions internes

| Fonction | Description |
|---|---|
| `static gfx_flush()` | Proxy léger : appelle `rm68120_flush()`, puis appelle conditionnellement `snap_write()` lorsque `ENABLE_SNAPSHOT` est défini et qu'une capture est active. |
| `static snap_write()` | Se positionne à l'offset correct dans le fichier de capture pour le rectangle englobant et écrit les pixels. Effectue l'inversion d'octets inverse (big-endian → natif) pour le fichier. |

#### Flux d'encodage des couleurs

Toutes les fonctions de l'API publique acceptent des couleurs en **RGB565 natif** (endianness de l'hôte). `gfx.c` applique l'inversion big-endian avant d'écrire dans `line_buf` ou dans le tampon bitmap des caractères, juste avant d'appeler `gfx_flush()`.

```
Native RGB565 (caller)
    → (color >> 8) | (color << 8)   in gfx.c
    → big-endian in line_buf / char_buf
    → passed to rm68120_flush()
    → (v >> 8) | (v << 8)           in rm68120.c
    → native RGB565 sent to panel DMA
```

---

### `rm68120.c` — enveloppe du pilote d'affichage

Une enveloppe légère au-dessus du composant partagé `hardware/drivers_video_i80/disp_rm68120` (voir [display_i80_drivers](display_i80_drivers.md)). Elle ne réimplémente pas le protocole du panneau ; elle fournit seulement le lien d'initialisation, le sémaphore et l'inversion des octets du tampon intermédiaire.

#### Fonctions

| Fonction | Signature | Description |
|---|---|---|
| `rm68120_init` | `esp_err_t rm68120_init(void)` | Crée le sémaphore de flush (déjà libéré), configure le bus i80 avec `disp_rm68120_configure()` et stocke la poignée du panneau. |
| `rm68120_flush` | `void rm68120_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Prend le sémaphore (bloque si un DMA précédent est en cours), inverse les octets dans un tampon statique `scratch[SCREEN_WIDTH]`, appelle `esp_lcd_panel_draw_bitmap()`. `len` est un **nombre de pixels**, et non un nombre d'octets. |
| `static rm68120_flush_ready_cb` | `void IRAM_ATTR rm68120_flush_ready_cb(void)` | Rappel en contexte d'ISR invoqué par le pilote du bus i80 lorsqu'un transfert se termine. Libère le sémaphore et cède la main si une tâche de priorité supérieure a été débloquée. |

#### Configuration de l'initialisation

```c
disp_rm68120_config_t {
    .bus_config.bus_width          = 16,             // 16-bit data bus
    .bus_config.max_transfer_bytes = SCREEN_WIDTH*2, // one row at a time
    .io_config.pclk_hz             = TFT_PCLK_FREQ_HZ,
    .io_config.trans_queue_depth   = 10,
    .panel_config.bits_per_pixel   = 16,
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
}
```

Le rappel `rm68120_flush_ready_cb` est passé comme `user_ctx` à `disp_rm68120_configure()`, qui l'enregistre sur l'événement `on_color_trans_done` de l'IO du panneau i80 via `disp_rm68120_notify_flush_ready()` du pilote partagé.

---

## Système de capture

La fonctionnalité de capture enregistre une image brute plein écran sur la carte SD pendant un test d'usine. Elle est **activée explicitement à la compilation** via `ENABLE_SNAPSHOT`.

### Déroulement de la capture

```mermaid
flowchart TD
    BOOT0["GPIO_NUM_0 pressé\nsnapshot_check() détecte le front"]
    MOUNT["sdcard_mount()"]
    FIND["snap_find_next_number()\ntrouve le premier snapXXX.raw non utilisé"]
    BEGIN["gfx_snapshot_begin(filepath)\nOuvre le fichier, écrit l'en-tête de 8 octets\nPré-remplit en noir (blocs de 512 octets)"]
    REDRAW["Redessin complet de l'écran\ndraw_menu() ou draw_flashing_screen()\nTous les appels gfx_* écrivent désormais en double"]
    END["gfx_snapshot_end()\nfclose(s_snap_file)"]
    CONVERT["[Hôte] snap2png.py snapXXX.raw\nConvertit en PNG pour vérification visuelle"]

    BOOT0 --> MOUNT --> FIND --> BEGIN --> REDRAW --> END --> CONVERT
```

### Format du fichier brut

```
Offset  Size    Content
------  ------  ------------------------------------------
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   Raw RGB565 pixels, native endian, row-major
```

Taille totale du fichier : `8 + SCREEN_WIDTH × SCREEN_HEIGHT × 2` octets.

### Mappage des pixels de snap_write()

Pour chaque appel de flush intercepté pendant la capture, `snap_write()` calcule l'offset cible dans le fichier pour chaque ligne du rectangle englobant :

```
offset = SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2
```

Comme `gfx.c` stocke les pixels en big-endian dans les tampons de dessin, `snap_write()` effectue l'inversion vers le natif avant `fwrite()` :

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

### Comparaison entre la capture du BSP et celle de l'application d'usine

Le BSP du firmware principal (`board_init.c`) implémente son propre mécanisme de capture à l'intérieur de `lvgl_flush_cb()`. Les deux systèmes sont indépendants :

| Propriété | Capture de l'application d'usine | Capture BSP / LVGL |
|---|---|---|
| Emplacement | `gfx.c` — `ENABLE_SNAPSHOT` | `board_init.c` — `ESP3D_SNAPSHOT_FEATURE` |
| Point d'accroche | Proxy statique `gfx_flush()` | `lvgl_flush_cb()` avant `draw_bitmap` |
| Déclencheur | Appui sur `GPIO_NUM_0` | Couche UI / API `esp3d_snapshot_*` |
| Synchronisation | Aucune nécessaire (tâche unique) | Mutex (`g_snapshot.mutex`) |
| Format du fichier | `width(4) + height(4) + raw RGB565` | Flux de pixels bruts (pas d'en-tête) |

## Diagramme de flux de données

```mermaid
flowchart LR
    subgraph CALLER["factory_app_main"]
        C1["gfx_clear(BLACK)"]
        C2["gfx_draw_string(x,y,label)"]
        C3["gfx_fill_rect(x,y,w,h,color)"]
    end

    subgraph GFX["gfx.c"]
        LINEBUF["static line_buf\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_GFX["inversion des octets\nnatif vers big-endian"]
        FLUSH_PROXY["gfx_flush()\nFonction proxy"]
        SNAP_WRITE["snap_write()\n(si capture en cours)"]
    end

    subgraph RM["rm68120.c"]
        SEM_TAKE["xSemaphoreTake()\n(blocage si DMA occupé)"]
        SCRATCH["static scratch\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_RM["inversion des octets\nbig-endian vers natif"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SEM_GIVE["rm68120_flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SD["Carte SD\n/sdcard/snapXXX.raw"]

    C1 & C2 & C3 --> BYTESWAP_GFX
    BYTESWAP_GFX --> LINEBUF
    LINEBUF --> FLUSH_PROXY
    FLUSH_PROXY --> SEM_TAKE
    FLUSH_PROXY -- "si ENABLE_SNAPSHOT\net capture en cours" --> SNAP_WRITE
    SNAP_WRITE --> SD
    SEM_TAKE --> BYTESWAP_RM
    BYTESWAP_RM --> SCRATCH
    SCRATCH --> DRAW_BMP
    DRAW_BMP -- "interruption de fin de DMA" --> SEM_GIVE
```

---

## Dépendances

### Dépendances de compilation

| Dépendance | Chemin | Rôle |
|---|---|---|
| `gfx.h` | `Factory/main/gfx.h` | En-tête de l'API GFX publique |
| `rm68120.h` | `Factory/main/rm68120.h` | En-tête de l'API wrapper RM68120 |
| `font12x24.h` | `Factory/main/font12x24.h` | Police bitmap embarquée 12×24 pixels |
| `hw_config.h` | `Factory/main/hw_config.h` | Définitions des broches, `SCREEN_WIDTH`, `SCREEN_HEIGHT`, `TFT_PCLK_FREQ_HZ` |
| `disp_rm68120.h` | `hardware/drivers_video_i80/disp_rm68120/` | Composant i80 partagé (voir [display_i80_drivers](display_i80_drivers.md)) |
| `factory_log.h` | `Factory/main/factory_log.h` | Macro `FACTORY_LOGD` (silence le bruit de la pile SD) |
| FreeRTOS | ESP-IDF | `SemaphoreHandle_t`, `xSemaphoreTake`, `xSemaphoreGiveFromISR` |
| `esp_lcd` | ESP-IDF | `esp_lcd_panel_handle_t`, `esp_lcd_panel_draw_bitmap` |

### Graphe de dépendances à l'exécution

```mermaid
graph TD
    GFX["gfx.c"]
    RM_WRAP["rm68120.c"]
    SHARED_DRV["disp_rm68120\n(composant matériel partagé)"]
    FREERTOS["FreeRTOS\nSémaphore binaire"]
    ESP_LCD["esp_lcd\ndessin du bitmap du panneau"]
    SD_CARD["Carte SD\n(optionnel, instantané uniquement)"]

    GFX --> RM_WRAP
    RM_WRAP --> SHARED_DRV
    RM_WRAP --> FREERTOS
    SHARED_DRV --> ESP_LCD
    GFX -.->|ENABLE_SNAPSHOT| SD_CARD
```

---

## Relation avec le BSP

Le BSP ([esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)) et l'affichage de l'application d'usine partagent le même composant matériel sous-jacent `disp_rm68120`. Ils ne sont **jamais actifs en même temps** — l'application d'usine s'exécute indépendamment du firmware principal. Leurs schémas `i80_flush_ready_cb` / `rm68120_flush_ready_cb` suivent la même discipline de sémaphore pour la même raison sous-jacente (ordonnancement asynchrone du DMA).

```mermaid
graph TB
    subgraph FACTORY["Application d'usine (ce module)"]
        FA_GFX["gfx.c\nAPI pixel simple"]
        FA_RM["rm68120.c\nWrapper + sémaphore"]
    end

    subgraph BSP["BSP de la carte (firmware principal)"]
        BSP_LVGL["lvgl_flush_cb()\nrendu partiel LVGL"]
        BSP_CB["i80_flush_ready_cb()\nlv_display_flush_ready()"]
    end

    SHARED["hardware/drivers_video_i80/disp_rm68120\nComposant partagé"]

    FA_RM --> SHARED
    BSP_LVGL --> SHARED
    BSP_CB -.->|"signale la fin du flush LVGL"| BSP_LVGL

    PANEL["Panneau LCD RM68120"]
    SHARED --> PANEL
```

---

## Comparaison avec les modules d'affichage des autres cartes

Le sous-système d'affichage de l'application d'usine existe sous une structure parallèle sur chaque carte prise en charge. Cette carte est l'une des deux de la famille à utiliser un bus parallèle i80 :

| Carte | Module | Contrôleur | Type de bus | Fichier de pilote |
|---|---|---|---|---|
| **esp32s3_hmi43v3** | **esp32s3_hmi43v3_factory_app_display** | **RM68120** | **i80 16 bits** | **`rm68120.c`** |
| esp32s3_zx3d50ce02s_usrc_4832 | esp32s3_zx3d50ce02s_usrc_4832_factory_app (affichage) | ST7796 | i80 | `st7796_i80.c` |
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | `st7796.c` |
| esp32s3_8048s043c / 8048s050c | esp32s3_8048s043c_factory_app (affichage) | ST7262 | RGB parallèle | `st7262.c` |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | ST7262 | RGB parallèle | — |

Toutes les cartes partagent la même surface d'API `gfx.c` et le même format de fichier d'instantané utilisé par `snap_write()`. Seul le fichier du pilote d'affichage et l'interface de bus diffèrent.

---

## Décisions de conception clés

1. **Aucun framebuffer** : Le rendu est immédiat et ligne par ligne via `line_buf[SCREEN_WIDTH]`. Cela minimise l'utilisation de la RAM sur un ESP32-S3 où la DRAM est contrainte, au prix de l'absence d'état de scène conservé.

2. **Convention big-endian dans gfx.c** : En écrivant toujours en big-endian dans `gfx.c`, le fichier est portable entre les cartes SPI et i80. Chaque wrapper de pilote est responsable de l'inversion des octets adaptée à son bus.

3. **Sémaphore libéré à l'initialisation** : Le premier appel à `rm68120_flush()` est garanti de se poursuivre sans blocage. Les appels suivants attendent le DMA en cours au lieu d'ajouter une seconde image de latence.

4. **`IRAM_ATTR` sur le callback d'ISR** : `rm68120_flush_ready_cb()` s'exécute depuis l'ISR du bus i80 et doit résider en IRAM pour éviter les blocages liés aux cache-miss pendant les lectures de flash.

5. **`snap_write()` se positionne plutôt qu'il n'ajoute** : Le fichier d'instantané est prérempli en noir dans `gfx_snapshot_begin()` afin que les captures partielles (par exemple si l'application plante en plein dessin) produisent un fichier valide avec des zones noires plutôt qu'un fichier tronqué.

---

## Documentation associée

- [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) — Application d'usine parente
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — Logique du menu et tous les appelants de `gfx_*`
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — Board Support Package (LVGL + même pilote RM68120)
- [display_i80_drivers](display_i80_drivers.md) — Composants matériels partagés RM68120 et ST7796-i80
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — Carte SD (destination du fichier d'instantané)
- [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) — Outil hôte `snap2png.py` pour la conversion des instantanés
- `docs/architecture/display_drivers.md` — Aperçu de l'architecture des pilotes d'affichage (SPI vs RGB-parallèle vs i80)
- `docs/Factory/` — Aperçu de l'application d'usine et procédures de flashage
