---
title: "Initialisation de la carte BSP — Pipeline de vidage de l'affichage"
---

# Initialisation de la carte BSP — Pipeline de vidage de l'affichage

## Introduction

Le sous-module `bsp_board_initialization_display` met en œuvre le **pipeline de vidage de l'affichage, de LVGL vers le matériel**, pour chaque carte prise en charge. Il constitue la fine frontière entre le moteur de rendu de LVGL et le pilote sous-jacent du contrôleur de dalle, et est chargé de :

- Transférer vers la dalle d'affichage physique les tampons de dessin LVGL complétés
- Signaler à LVGL que le transfert matériel est terminé (afin qu'il puisse réutiliser le tampon)
- Capturer les données de pixels brutes pour la fonctionnalité facultative de capture d'écran/instantané
- Gérer la synchronisation propre à chaque bus (sémaphores VSYNC pour le RGB, rappels d'ISR pour le SPI/I80)
- Réduire temporairement l'horloge de pixels RGB pendant l'accès au système de fichiers de la carte SD ou de la flash (`bsp_accessFs` / `bsp_releaseFs`)

Ce module ne gère **pas** l'initialisation de LVGL, l'allocation des tampons ni les entrées tactiles — cela relève des modules frères [bsp_board_initialization_lvgl](bsp_board_initialization_lvgl.md) et [bsp_board_initialization_touch](bsp_board_initialization_touch.md).

---

## Position dans la hiérarchie du BSP

```mermaid
graph TD
    HAL["Couche_Abstraction_Matérielle (BSP)"]
    BI["bsp_board_initialization"]
    BID["bsp_board_initialization_display\n(module actuel)"]
    BIL["bsp_board_initialization_lvgl"]
    BIT["bsp_board_initialization_touch"]
    BII["bsp_board_initialization_inputs"]
    DSP_SPI["bsp_display_drivers_spi"]
    DSP_I80["bsp_display_drivers_i80"]
    DSP_RGB["bsp_display_drivers_rgb"]

    HAL --> BI
    BI --> BID
    BI --> BIL
    BI --> BIT
    BI --> BII
    BID --> DSP_SPI
    BID --> DSP_I80
    BID --> DSP_RGB
```

Voir [bsp_board_initialization.md](bsp_board_initialization.md) pour la séquence complète d'initialisation de la carte qui appelle ce module.

---

## Cartes prises en charge et interfaces d'affichage

Chaque carte concernée utilise un bus physique différent pour piloter son contrôleur de dalle. Le type de bus détermine le mécanisme de signalisation de fin de vidage utilisé.

| Carte | Contrôleur de dalle | Type de bus | Signal de vidage terminé |
|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB parallèle | `disp_on_vsync_event` (sémaphore ISR VSYNC) |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 (I80) | `i80_flush_ready_cb` (rappel du pilote) |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 (I80) | `i80_flush_ready_cb` (rappel du pilote) |
| `pibot_pendant_v1_0` | ILI9341 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |

Pour les détails du pilote au niveau matériel (commandes d'initialisation de la dalle, horloge SPI, synchronisation RGB), voir :
- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)

---

## Architecture : trois variantes de pipeline de vidage

Les cinq cartes partagent un seul pipeline de vidage logique — elles ne diffèrent que par la manière dont le matériel signale le « transfert terminé » à LVGL.

```mermaid
graph LR
    subgraph LVGL["LVGL (cœur 1)"]
        RENDER["Moteur de rendu\nlv_refr_task"]
        FLUSH_CB["lvgl_flush_cb()"]
    end

    subgraph SPI_PATH["Chemin SPI\n(ILI9341 / ST7796 SPI)"]
        SPI_DRV["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\nISR on_color_trans_done"]
    end

    subgraph I80_PATH["Chemin I80\n(RM68120 / ST7796 i80)"]
        I80_DRV["esp_lcd_panel_draw_bitmap()"]
        I80_DONE["i80_flush_ready_cb()\ncallback de flush du pilote"]
    end

    subgraph RGB_PATH["Chemin RGB\n(EK9716)"]
        RGB_SEM["sem_gui_ready /\nsem_vsync_end"]
        RGB_DRV["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\nISR VSYNC"]
    end

    RENDER -->|"tampon de dessin prêt"| FLUSH_CB
    FLUSH_CB -->|"carte SPI"| SPI_DRV --> SPI_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"carte I80"| I80_DRV --> I80_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"carte RGB"| RGB_SEM -->|"attente VSYNC"| RGB_DRV --> RGB_VSYNC -->|"lv_display_flush_ready()"| RENDER
```

---

## Référence des fonctions principales

### `lvgl_flush_cb` — présente sur toutes les cartes

**Signature** (toutes les cartes) :
```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

Il s'agit de l'unique fonction enregistrée auprès de LVGL via `lv_display_set_flush_cb()`. LVGL l'appelle depuis sa tâche de rendu chaque fois qu'un tampon de dessin partiel est prêt à être envoyé à l'affichage.

**Responsabilités, dans l'ordre** :

1. **Capture d'instantané** (conditionnée par `ESP3D_SNAPSHOT_FEATURE`) : si une capture d'écran est en cours, les données de pixels de la zone de vidage courante sont écrites dans un fichier par blocs de 120 octets avant que les données ne soient envoyées à la dalle.
2. **Permutation d'octets des couleurs** (`DISPLAY_SWAP_COLOR_FLAG`) : permute éventuellement l'ordre des octets RGB565 sur place à l'aide de `lv_draw_sw_rgb565_swap()` lorsque le contrôleur de dalle attend un ordre des octets différent de celui du format interne de LVGL.
3. **Synchronisation selon le type de bus** (RGB uniquement) : libère `sem_gui_ready` et attend sur `sem_vsync_end` pour aligner le transfert du bitmap sur l'impulsion VSYNC de l'affichage (voir la [section spécifique au RGB](#disp_on_vsync_event--carte-rgb-uniquement)).
4. **Transfert DMA** : appelle `esp_lcd_panel_draw_bitmap()` pour envoyer le tampon de pixels au contrôleur de dalle via le bus physique.
5. **Signalisation de fin de vidage** : pour les cartes SPI et I80, l'appel à `lv_display_flush_ready()` n'est **pas** effectué ici — il est reporté à un rappel d'ISR (`notify_lvgl_flush_ready` ou `i80_flush_ready_cb`) déclenché lorsque le transfert DMA est terminé. Pour la carte RGB, `lv_display_flush_ready()` est appelé directement à la fin de `lvgl_flush_cb` (après le transfert conditionné par le VSYNC).

> ⚠️ **Règle de threading LVGL** : `lvgl_flush_cb` s'exécute sur le cœur 1, à l'intérieur de la tâche LVGL. Le chemin d'écriture de l'instantané utilise un mutex FreeRTOS (`g_snapshot.mutex`) avec un `xSemaphoreTake(..., 0)` non bloquant afin d'éviter de bloquer la tâche LVGL lorsque le système d'instantané n'est pas disponible.

---

### `notify_lvgl_flush_ready` — cartes SPI uniquement

**Cartes** : `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

**Signature** :
```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

Enregistrée comme rappel `on_color_trans_done` sur le handle `esp_lcd_panel_io`. Le pilote SPI LCD d'ESP-IDF déclenche ce rappel depuis son ISR lorsque le transfert DMA d'un bitmap est terminé. `user_ctx` transporte le pointeur `lv_display_t *` défini lors de `init_lvgl()`.

```c
lv_display_flush_ready((lv_display_t *)user_ctx);
return false;  // no high-priority task woken
```

Cet appel débloque le planificateur de rendu de LVGL, qui peut ainsi démarrer immédiatement la trame suivante ou le vidage partiel suivant.

---

### `i80_flush_ready_cb` — cartes I80 uniquement

**Cartes** : `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`

**Signature** :
```c
static void i80_flush_ready_cb(void);
```

Transmise comme pointeur de fonction au pilote d'affichage I80 propre à la carte lors de la configuration (par ex. `disp_rm68120_configure(&cfg, i80_flush_ready_cb)`). Le pilote I80 l'appelle depuis son ISR de fin de transfert. Comme la couche d'abstraction du pilote I80 masque le type du rappel, cette fonction ne prend aucun paramètre et utilise directement le pointeur statique du module `lvgl_display` :

```c
lv_display_flush_ready(lvgl_display);
```

Cela diffère du chemin SPI, où le pointeur d'affichage est transmis via `user_ctx`. Les deux mécanismes produisent le même effet : débloquer la tâche de rendu de LVGL une fois le DMA terminé.

---

### `disp_on_vsync_event` — carte RGB uniquement

**Carte** : `esp32s3_8048s070c`

**Signature** :
```c
static bool disp_on_vsync_event(esp_lcd_panel_handle_t panel,
                                const esp_lcd_rgb_panel_event_data_t *event_data,
                                void *user_data);
```

Enregistrée comme rappel d'événement `.on_vsync` sur la dalle RGB via `esp_lcd_rgb_panel_register_event_callbacks()`. Contrairement aux dalles SPI/I80, les dalles RGB diffusent en continu les données de pixels depuis un seul tampon de trame. Cela signifie qu'un appel à `esp_lcd_panel_draw_bitmap()` écrit dans le tampon de balayage actif ; sans synchronisation, le moteur de balayage DMA peut lire un tampon partiellement mis à jour, ce qui provoque des déchirures d'image visibles.

Le rappel VSYNC met en œuvre une poignée de main à deux sémaphores :

| Étape | Tâche LVGL | ISR VSYNC |
|---|---|---|
| 1 | Rendu terminé, `lvgl_flush_cb` appelé | — |
| 2 | `xSemaphoreGive(sem_gui_ready)` | — |
| 3 | `xSemaphoreTake(sem_vsync_end, MAX_DELAY)` — **bloque** | — |
| 4 | — | `xSemaphoreTakeFromISR(sem_gui_ready)` — non bloquant |
| 5 | — | `xSemaphoreGiveFromISR(sem_vsync_end)` — débloque LVGL |
| 6 | `esp_lcd_panel_draw_bitmap()` — sûr : le balayage vient de démarrer une nouvelle trame | — |
| 7 | `lv_display_flush_ready()` | — |

La valeur de retour `BaseType_t high_task_awoken` permet à FreeRTOS d'effectuer immédiatement un changement de contexte vers la tâche LVGL depuis le contexte d'ISR si la libération de `sem_vsync_end` a réveillé une tâche de priorité supérieure.

---

### `bsp_accessFs` / `bsp_releaseFs` — carte RGB uniquement

**Carte** : `esp32s3_8048s070c`
**Conditionnel** : `ESP3D_PATCH_FS_ACCESS_RELEASE`

```c
esp_err_t bsp_accessFs(void);
esp_err_t bsp_releaseFs(void);
```

Sur la carte RGB, l'horloge de pixels (`DISPLAY_PCLK_FREQ_HZ`) et l'horloge SPI de la carte SD/Flash partagent le routage GPIO ou la bande passante du bus. À pleine vitesse d'horloge de pixels, un accès simultané au système de fichiers en SPI provoque une corruption de données ou des blocages DMA. Ces deux fonctions sont appelées par `ESP3DFlash::accessFS()` et `ESP3DSd::accessFS()` (déclarées dans `board_init.h`) pour réduire l'horloge de pixels avant une opération sur le système de fichiers, puis la restaurer ensuite.

```c
esp_err_t bsp_accessFs(void) {
    // Reduce pixel clock to DISPLAY_PATCH_FS_FREQ_HZ
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PATCH_FS_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));  // let clock settle
    return ESP_OK;
}

esp_err_t bsp_releaseFs(void) {
    // Restore normal pixel clock
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PCLK_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));
    return ESP_OK;
}
```

Les deux fonctions se protègent contre un handle `disp_panel` `NULL` (elles renvoient `ESP_OK` silencieusement si la dalle n'a jamais été initialisée). Le `vTaskDelay` après le changement d'horloge permet au PLL de l'affichage de se stabiliser avant le début de l'accès au système de fichiers ou la reprise du rendu.

---

## Diagrammes de flux de données

### Pipeline SPI (`pibot_pendant_v1_0`, `esp32s3_bzm_tft35_gt911`)

```mermaid
sequenceDiagram
    participant LVGL as LVGL Tâche de rendu (Cœur 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Écriture d'instantané (facultatif)
    participant SPI as Pilote SPI esp_lcd (DMA)
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FCB: appel avec le tampon de dessin + la zone
    FCB->>SNAP: écrire les pixels dans le fichier (si capture en cours)
    FCB->>FCB: rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SPI: esp_lcd_panel_draw_bitmap()
    Note over SPI: Transfert DMA en cours
    SPI-->>ISR: Rappel on_color_trans_done
    ISR->>LVGL: lv_display_flush_ready()
    Note over LVGL: Image suivante / vidage partiel planifié
```

### Pipeline Intel 8080 (`esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`)

```mermaid
sequenceDiagram
    participant LVGL as Tâche de rendu LVGL (cœur 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Écriture d'instantané (facultatif)
    participant I80 as Pilote esp_lcd I80 (DMA)
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FCB: appel avec tampon de dessin + zone
    FCB->>SNAP: écrire les pixels dans un fichier (si capture en cours)
    FCB->>FCB: rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>I80: esp_lcd_panel_draw_bitmap()
    Note over I80: Transfert DMA parallèle I80
    I80-->>ISR: rappel de fin de transfert
    ISR->>LVGL: lv_display_flush_ready()
```

### Pipeline RGB parallèle (`esp32s3_8048s070c`)

```mermaid
sequenceDiagram
    participant LVGL as Tâche de rendu LVGL (cœur 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Écriture d'instantané (facultatif)
    participant SEM as Paire de sémaphores
    participant RGB as Balayage DMA du panneau RGB
    participant VSYNC as disp_on_vsync_event() [ISR]

    LVGL->>FCB: appel avec tampon de dessin + zone
    FCB->>SNAP: écrit les pixels dans un fichier (si capture en cours)
    FCB->>FCB: rgb565_swap (si DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SEM: xSemaphoreGive(sem_gui_ready)
    FCB->>SEM: xSemaphoreTake(sem_vsync_end, MAX_DELAY)
    Note over FCB,SEM: BLOQUÉ - en attente de l'impulsion VSYNC
    RGB-->>VSYNC: l'ISR VSYNC se déclenche
    VSYNC->>SEM: TakeFromISR(sem_gui_ready)
    VSYNC->>SEM: GiveFromISR(sem_vsync_end)
    SEM-->>FCB: débloqué
    FCB->>RGB: esp_lcd_panel_draw_bitmap()
    FCB->>LVGL: lv_display_flush_ready()
```

> **Pourquoi la synchronisation VSYNC est importante** : Le moteur DMA RGB lit en continu le tampon de trame. Sans le verrou de semaphore, LVGL pourrait commencer à écrire de nouveaux pixels dans le même tampon que le DMA est en train de lire, ce qui produirait un tearing horizontal. La paire de semaphores garantit que l'écriture du bitmap a lieu immédiatement après un front VSYNC — au point le plus sûr de la période de trame.

---

## Intégration de la fonctionnalité Snapshot

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé à la compilation, chaque implémentation de `lvgl_flush_cb` inclut un chemin de capture de pixels en ligne. LVGL rend en mode partiel (zone par zone), la capture accumule donc les données sur plusieurs appels de flush jusqu'à ce que `captured_pixels >= expected_pixels`.

```mermaid
flowchart TD
    START["lvgl_flush_cb() appelé"]
    SNAP_CHECK{g_snapshot.ongoing ?}
    MUTEX_TRY{"xSemaphoreTake\n(mutex, 0)"}
    WRITE["fwrite() par blocs de 120 octets"]
    WRITE_ERR{Erreur d'écriture ?}
    COMPLETE{"captured_pixels\n≥ expected_pixels ?"}
    DONE_SNAP["g_snapshot.ongoing = false\ng_snapshot.error = true/false"]
    CONTINUE["Échange de couleurs + transfert bus\n(chemin de vidage normal)"]

    START --> SNAP_CHECK
    SNAP_CHECK -->|Non| CONTINUE
    SNAP_CHECK -->|Oui| MUTEX_TRY
    MUTEX_TRY -->|Échec - ignorer| CONTINUE
    MUTEX_TRY -->|Acquis| WRITE
    WRITE --> WRITE_ERR
    WRITE_ERR -->|Oui - définir l'erreur + abandon| DONE_SNAP
    WRITE_ERR -->|Non| COMPLETE
    COMPLETE -->|Oui - capture terminée| DONE_SNAP
    COMPLETE -->|Non - d'autres zones en attente| CONTINUE
    DONE_SNAP --> CONTINUE
```

**Contraintes clés** :
- Le mutex est pris en mode **non bloquant** (`timeout = 0`) pour garantir que la tâche LVGL n'est jamais suspendue en attente de l'état de la capture.
- Les écritures fichier utilisent des blocs fixes de 120 octets afin de rester dans les schémas d'allocation de pile et de tas sûrs pour l'ESP32 (voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).
- En cas d'erreur, `g_snapshot.error` et `g_snapshot.ongoing` sont tous deux positionnés afin d'arrêter la capture sans planter.
- La taille d'un pixel est déterminée à l'exécution à partir de `sizeof(lv_color_t)` (2 octets pour RGB565, 4 octets pour ARGB8888).

---

## Flux du patch d'accès FS RGB

Ce flux ne s'applique qu'aux cartes utilisant l'interface parallèle RGB (`esp32s3_8048s070c`) lorsque `ESP3D_PATCH_FS_ACCESS_RELEASE` est défini.

```mermaid
sequenceDiagram
    participant FS as ESP3DFlash / ESP3DSd
    participant BSP as bsp_accessFs / bsp_releaseFs
    participant RGB as RGB Panel Driver (EK9716)

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay - stabilisation de l'horloge
    BSP-->>FS: ESP_OK
    FS->>FS: Lecture ou écriture de la carte SD / Flash
    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay - stabilisation de l'horloge
    BSP-->>FS: ESP_OK
```

---

## Carte des interactions entre composants

```mermaid
graph LR
    subgraph BSP["BSP de la carte - board_init.c"]
        LFC["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()"]
        NLFR["notify_lvgl_flush_ready()"]
        I80CB["i80_flush_ready_cb()"]
        AFS["bsp_accessFs()\nbsp_releaseFs()"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LDISP["lv_display_t"]
        LFR["lv_display_flush_ready()"]
    end

    subgraph DRIVERS["Pilotes de panneau"]
        SPI_DRV["disp_ili9341_spi\ndisp_st7796_spi"]
        I80_DRV["disp_rm68120\ndisp_st7796_i80"]
        RGB_DRV["disp_ek9716"]
    end

    subgraph FS_LAYER["Couche système de fichiers"]
        ESP3DFLASH["ESP3DFlash\nESP3DSd"]
    end

    LDISP -->|callback de flush| LFC
    LFC -->|cartes SPI| SPI_DRV
    LFC -->|cartes I80| I80_DRV
    LFC -->|carte RGB après la porte VSYNC| RGB_DRV

    SPI_DRV -->|ISR on_color_trans_done| NLFR --> LFR
    I80_DRV -->|callback de fin de transfert| I80CB --> LFR
    RGB_DRV -->|ISR VSYNC| VSYNC
    VSYNC -->|libère sem_vsync_end| LFC
    LFC -->|carte RGB uniquement| LFR

    ESP3DFLASH -->|avant l'opération FS| AFS
    AFS -->|limitation set_pclk / restauration| RGB_DRV
```

---

## Gardes de fonctionnalités à la compilation

| Macro de garde | Effet sur ce module |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Pipeline de flush entier compilé uniquement lorsque la valeur vaut `1`. Si `0`, les fonctions d'accès renvoient `NULL`. |
| `ESP3D_SNAPSHOT_FEATURE` | Le bloc de capture de pixels dans `lvgl_flush_cb` est compilé conditionnellement. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | `bsp_accessFs()` / `bsp_releaseFs()` compilés uniquement lorsque la valeur vaut `1` (cartes RGB). |
| `DISPLAY_SWAP_COLOR_FLAG` | Constante de configuration propre à chaque carte ; `0` saute entièrement l'appel à `lv_draw_sw_rgb565_swap()`. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Contrôle le nombre de tampons dans `init_lvgl()` (module voisin) ; le chemin de flush est identique en tampon simple et en double tampon. |

---

## Contraintes de conception clés

1. **Règle du mono-thread LVGL** : `lvgl_flush_cb` ne doit jamais bloquer la tâche LVGL pendant une durée non bornée. Le mutex de la capture utilise `xSemaphoreTake(..., 0)` (non bloquant). Sur les cartes RGB, `xSemaphoreTake(sem_vsync_end, portMAX_DELAY)` est borné par la période de rafraîchissement de l'affichage (typiquement 60 Hz → ≤ 17 ms).

2. **Sécurité en ISR** : `disp_on_vsync_event` et `notify_lvgl_flush_ready` s'exécutent en contexte ISR. Ils n'utilisent que les primitives FreeRTOS `FromISR`. `disp_on_vsync_event` renvoie `high_task_awoken` pour permettre un changement de contexte immédiat vers la tâche LVGL débloquée.

3. **Flush-ready doit être appelé exactement une fois par flush** : le mode de rendu partiel de LVGL appelle `lvgl_flush_cb` de manière répétée. Chaque appel doit donner lieu à exactement un `lv_display_flush_ready()` — ni plus, ni moins. L'omettre provoque un interblocage de LVGL ; l'appeler deux fois corrompt l'état du rendu.

4. **Garde nulle de `disp_panel` dans `bsp_accessFs`** : les deux fonctions d'accès FS vérifient `if (!disp_panel) return ESP_OK` pour gérer en toute sécurité les appels survenant au tout début du démarrage, avant l'initialisation du panneau.

5. **Aucune allocation dynamique dans le chemin de flush** : les tampons de dessin sont alloués une seule fois lors de `init_lvgl()` (voir [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)). Sur les cartes RGB, `MALLOC_CAP_SPIRAM` est utilisé (PSRAM externe requise). Sur les cartes SPI/I80, `MALLOC_CAP_DMA` est utilisé (SRAM interne capable de DMA). Le chemin de flush lui-même ne fait aucune allocation dynamique.

---

## Documentation associée

| Document | Relation |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Module parent : séquence complète d'initialisation de la carte et point d'entrée `board_init()` |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Voisin : initialisation de LVGL, allocation des tampons de dessin, configuration du timer de tick |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Voisin : initialisation du contrôleur tactile et `touch_read_cb` enregistré sur le même `lv_display_t` |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | Pilotes de panneau SPI (ILI9341, ST7796 SPI) — appelés depuis `board_init()` avant `init_lvgl()` |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Pilotes de panneau Intel 8080 (RM68120, ST7796 i80) |
| [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) | Pilotes de panneau parallèle RGB (EK9716) |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Référence d'architecture : architecture des pilotes SPI vs RGB, calculs d'orientation/rotation, résolution physique vs logique |
| [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Règles d'allocation mémoire pertinentes pour le dimensionnement des tampons et les schémas d'écriture par blocs |
