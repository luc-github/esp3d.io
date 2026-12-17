---
title: "Contrôleurs tactiles BSP"
---

# Contrôleurs tactiles BSP

## Introduction

Le module `bsp_touch_controllers` fournit un ensemble unifié de pilotes matériels pour la saisie
tactile sur toutes les variantes de carte prises en charge. Il constitue la couche tactile de plus
bas niveau de la pile BSP, située entre le silicium brut du contrôleur tactile et la couche
[Initialisation de la carte BSP](bsp_bsp_board_initialization.md), qui transmet les données
tactiles au framework d'appareils d'entrée LVGL.

Quatre pilotes indépendants couvrent l'ensemble des contrôleurs tactiles déployés sur les cartes
prises en charge :

| Pilote | Technologie | Bus | Cartes typiques |
|--------|-----------|-----|----------------|
| `touch_ft5x06` | Capacitif — famille FocalTech FT5x06 | I2C | `esp32_3248s035c`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| `touch_ft6336u` | Capacitif — FocalTech FT6336U | I2C | `esp32s3_4827s043c` |
| `touch_gt911` | Capacitif — Goodix GT911 | I2C | `esp32s3_bzm_tft35_gt911`, série `esp32s3_8048*` |
| `touch_xpt2046` | Résistif — XPT2046 | SPI (partagé avec l'écran) | `esp32_2432s028r`, `esp32_3248s035r`, `pibot_pendant_v1_0` |

Les quatre pilotes exposent une **forme d'API publique identique** (`configure` / `read` /
`get_x_max` / `get_y_max` / `deinit`), ce qui permet au code de niveau carte de remplacer les
contrôleurs sans toucher à la couche d'intégration LVGL.

---

## Architecture

### Position du module dans la pile BSP

Le module `bsp_touch_controllers` ne dépend que des pilotes périphériques ESP-IDF (I2C, SPI, GPIO)
et de `esp3d_log`. Il est utilisé exclusivement par les fichiers `board_init.c` propres à chaque
carte, qui acheminent les données tactiles vers l'appareil pointeur `lv_indev_t` de LVGL.

```mermaid
graph TD
    subgraph bsp_touch_controllers ["Contrôleurs tactiles BSP (ce module)"]
        FT5["touch_ft5x06\nFocalTech FT5x06\nI2C capacitif"]
        FT6["touch_ft6336u\nFocalTech FT6336U\nI2C capacitif"]
        GT9["touch_gt911\nGoodix GT911\nI2C capacitif"]
        XPT["touch_xpt2046\nXPT2046\nSPI résistif"]
    end

    subgraph idf ["Pilotes périphériques ESP-IDF"]
        I2C["driver/i2c"]
        SPI["driver/spi_master"]
        GPIO["driver/gpio"]
    end

    subgraph bsp_board ["Initialisation de la carte BSP"]
        BSP["board_init.c (par carte)\ninit_touch_controller()\ntouch_read_cb()"]
    end

    subgraph lvgl_input ["Périphérique d'entrée LVGL (cœur 1)"]
        INDEV["lv_indev_t\nLV_INDEV_TYPE_POINTER\nminuteur de lecture de 10 ms"]
    end

    ACT["activity_manager\narbitrage du réveil"]

    FT5 --> I2C & GPIO
    FT6 --> I2C & GPIO
    GT9 --> I2C & GPIO
    XPT --> SPI & GPIO

    BSP --> FT5 & FT6 & GT9 & XPT
    BSP --> INDEV
    BSP --> ACT
```

### Position dans l'arborescence des modules BSP

```mermaid
graph LR
    HAL["Couche d'abstraction matérielle"]
    BSP["bsp"]
    BBI["bsp_bsp_board_initialization"]
    BTC["bsp_touch_controllers\n(module actuel)"]
    BSD_SPI["bsp_display_drivers_spi"]
    BSD_I80["bsp_display_drivers_i80"]
    BSD_RGB["bsp_display_drivers_rgb"]
    BUS["bsp_bus_drivers"]
    IOX["bsp_io_expanders"]
    PHY["bsp_physical_inputs"]

    HAL --> BSP
    BSP --> BBI
    BSP --> BTC
    BSP --> BSD_SPI
    BSP --> BSD_I80
    BSP --> BSD_RGB
    BSP --> BUS
    BSP --> IOX
    BSP --> PHY

    BBI --> BTC
    BBI --> BUS
```

---

## Description des pilotes

### touch_ft5x06 — Famille FocalTech FT5x06 (capacitif I2C)

**Source :** `hardware/common/drivers/touch_ft5x06/`

Le pilote FT5x06 cible les circuits intégrés FocalTech FT5206/FT5306/FT5406 et les circuits
compatibles. Toutes les adresses de registre sont sur 8 bits.

**Caractéristiques principales :**
- Sondage d'une liste terminée par 0 de jusqu'à deux adresses I2C candidates à l'initialisation —
  les cartes peuvent être livrées avec l'une ou l'autre adresse selon les résistances de pull.
- Écriture des seuils de calibration recommandés par le fabricant (`THGROUP`, `THPEAK`, `THCAL`,
  `THWATER`, `THTEMP`, `THDIFF`, `PERIODACTIVE`, `PERIODMONITOR`) sur chaque adresse candidate
  pendant la boucle de sondage ; la première adresse qui acquitte (ACK) est conservée.
- Peut détecter automatiquement la résolution de l'écran depuis le périphérique lui-même : passe
  en mode test (`FT5X06_TEST_STATE`) et lit les registres `0x0C–0x0F` lorsque `x_max`/`y_max`
  valent 0 dans la configuration.
- La broche d'interruption n'est utilisée que comme **indication** — l'ISR définit
  `volatile bool _touch_active` ; le registre I2C fait foi.
- Délai d'attente I2C de 50 ms sur toutes les transactions afin d'éviter de bloquer la tâche LVGL.

**Séquence d'initialisation :**
1. Placer la broche INT à l'état bas (sortie) comme strap d'adresse pré-reset.
2. Basculer la broche RST : BAS (10 ms) → HAUT (10 ms).
3. Reconfigurer la broche INT en entrée flottante avec ISR sur front descendant.
4. Parcourir `i2c_addr[]` : écrire les registres de calibration, lire les identifiants
   Vendor/Firmware. Le premier succès l'emporte.
5. Si `x_max`/`y_max` == 0 : lire les registres de résolution en mode test, puis restaurer le mode
   de fonctionnement.
6. Appliquer `swap_xy` aux limites des axes si cela est configuré.

---

### touch_ft6336u — FocalTech FT6336U (capacitif I2C)

**Source :** `hardware/common/drivers/touch_ft6336u/`

Le FT6336U est un contrôleur capacitif à adresse unique et fixe, destiné aux panneaux plus petits.

**Caractéristiques principales :**
- Adresse I2C unique (pas de boucle de sondage). Utilise une **vraie lecture de registre** du
  Chip ID (`0xA3`) comme ping du périphérique, car les écritures I2C de longueur nulle sont peu
  fiables avec le pilote I2C ancien d'ESP-IDF et renvoient `ESP_ERR_TIMEOUT` même lorsque le
  périphérique est présent.
- **Suivi hybride par interruption + par état :** le FT6336U ne déclenche pas toujours une
  interruption au relèvement du doigt. Le pilote conserve un drapeau `_was_pressed` et continue
  d'interroger les registres jusqu'à observer `touch_points == 0`, ce qui garantit que LVGL reçoit
  toujours une transition propre `LV_INDEV_STATE_RELEASED`.
- Prend en charge le mode interruption (`FT6336U_INTERRUPT_MODE = 1`) lorsqu'une broche INT est
  câblée, ou revient au mode de polling pur (`FT6336U_INTERRUPT_MODE = 0`) lorsque
  `int_pin == -1`.
- La séquence de reset matériel est obligatoire avant le ping — le périphérique ne répond pas sur
  I2C tant qu'il est maintenu en reset.

**Logique de détection du relâchement :**

```
ISR fires  → _touch_active = true
           → read registers → is_pressed = true → _was_pressed = true
Next tick  → _touch_active = false  BUT _was_pressed = true → still read registers
           → touch_points = 0 → is_pressed = false → _was_pressed = false → stop polling
```

---

### touch_gt911 — Goodix GT911 (capacitif I2C)

**Source :** `hardware/common/drivers/touch_gt911/`

Le GT911 est un contrôleur tactile capacitif 5 points largement utilisé sur les panneaux ESP32-S3
plus grands. Toutes les adresses de registre sont sur 16 bits.

**Caractéristiques principales :**
- **Strap d'adresse via la broche INT :** le GT911 échantillonne le niveau de la broche INT pendant
  le reset matériel pour sélectionner son adresse I2C. Le pilote maintient INT à l'état bas pendant
  la bascule de RST (sélectionnant 0x5D par défaut), puis reconfigure INT en entrée d'interruption.
- Sondage d'une liste terminée par 0 d'adresses candidates en lisant le registre Product ID
  (`0x8140`).
- Détection automatique de la résolution depuis `GT911_XY_MAX_REG` (`0x8048`) lorsque les valeurs
  de configuration valent 0. Le registre de 4 octets contient X-max (petit-endian) aux octets 0–1
  et Y-max aux octets 2–3.
- Registre d'état `0x814E` : bit 7 = tampon prêt, bits 3:0 = nombre de points de contact actifs.
  Le pilote **doit écrire 0 dans `0x814E`** après chaque lecture pour acquitter le tampon ; ne pas
  le faire bloque la ligne d'interruption.
- Toutes les transactions I2C utilisent un préfixe d'adresse sur 16 bits (deux octets d'adresse de
  registre).

**Résumé du strap d'adresse I2C :**

| Niveau INT pendant RST | Adresse I2C |
|----------------------|------------|
| BAS (par défaut du pilote) | 0x5D |
| HAUT | 0x14 |

---

### touch_xpt2046 — XPT2046 (résistif SPI)

**Source :** `hardware/common/drivers/touch_xpt2046/`

Le XPT2046 est un contrôleur tactile résistif avec ADC. Il diffère fondamentalement des pilotes
capacitifs I2C : il ne possède pas de tampon d'événements interne, nécessite une validation de la
pression et partage le bus SPI de l'écran.

**Caractéristiques principales :**
- **Bus SPI possédé par le code de niveau carte.** Le pilote reçoit un pointeur de fonction
  `touch_xpt2046_read_reg12_fn_t` au moment de la configuration. Le fichier
  `touch_xpt2046_def.h` de la carte fournit une implémentation statique inline utilisant
  `spi_device_transmit()`. Le XPT2046 est ajouté comme second périphérique sur le bus SPI de
  l'écran via `spi_bus_add_device()`.
- **Pas d'ISR.** La broche IRQ est échantillonnée de manière synchrone avec `gpio_get_level()` à
  chaque cycle de lecture.
- **Validation de la pression :** lit `CMD_Z1_READ` et `CMD_Z2_READ` ; calcule
  `z = z1 + 4095 − z2`. Si `z < touch_threshold`, la mesure est rejetée.
- Les valeurs ADC brutes sont sur 12 bits (0–4095). `invert_x`/`invert_y` effectuent le miroir par
  rapport à 4095 (la plage de l'ADC), et non par rapport à `x_max` (la résolution du panneau).
- Pas de détection automatique des coordonnées — `x_max`/`y_max` doivent toujours être définis dans
  la configuration.

**Format de transaction SPI (semi-duplex) :**
```
┌──────────────┬─────────────────────────────┐
│  CMD (8-bit) │  RX 16-bit → right-shift 3  │
└──────────────┴─────────────────────────────┘
```

---

## API publique

Les quatre pilotes exposent la même interface à cinq fonctions :

```c
/* Initialize the controller.
 * Must be called after the underlying bus (I2C or SPI) is ready.
 * Safe to call only once — subsequent calls return ESP_OK immediately. */
esp_err_t touch_xxx_configure(const touch_xxx_config_t *config);

/* Read current touch state. Non-blocking.
 * Called from touch_read_cb() at ~10 ms intervals on Core 1.
 * Returns { is_pressed=false, x=-1, y=-1 } when idle. */
touch_xxx_data_t touch_xxx_read(void);

/* Return the configured or auto-discovered horizontal resolution. */
uint16_t touch_xxx_get_x_max(void);

/* Return the configured or auto-discovered vertical resolution. */
uint16_t touch_xxx_get_y_max(void);

/* Release GPIO ISR handler and reset internal driver state.
 * Subsequent calls to touch_xxx_read() return not-pressed. */
void touch_xxx_deinit(void);
```

### Structure de données renvoyée (identique pour les quatre pilotes)

```c
typedef struct {
    bool    is_pressed;   /* true while the panel is being touched */
    int16_t x;            /* logical X coordinate; -1 when not pressed */
    int16_t y;            /* logical Y coordinate; -1 when not pressed */
} touch_xxx_data_t;
```

---

## Structures de configuration

### FT5x06 et GT911 — I2C, sondage multi-adresses

```c
typedef struct {
    uint8_t     i2c_addr[3];   /* 0-terminated list of candidate I2C addresses  */
    i2c_port_t  i2c_port;      /* ESP-IDF I2C port number                        */
    int         i2c_clk_speed; /* I2C bus clock in Hz                            */
    int8_t      rst_pin;       /* RST GPIO; -1 = not wired                       */
    int8_t      int_pin;       /* INT GPIO; -1 = pure polling mode               */
    bool        swap_xy;       /* swap logical X and Y axes                      */
    bool        invert_x;      /* mirror on X axis                               */
    bool        invert_y;      /* mirror on Y axis                               */
    uint16_t    x_max;         /* horizontal resolution; 0 = auto-discover       */
    uint16_t    y_max;         /* vertical resolution;   0 = auto-discover       */
} touch_ft5x06_config_t;
/* touch_gt911_config_t has the same field layout */
```

### FT6336U — I2C, adresse unique

```c
typedef struct {
    uint8_t     i2c_addr;      /* fixed I2C address (not a probe list)  */
    i2c_port_t  i2c_port;
    int         i2c_clk_speed;
    int8_t      rst_pin;
    int8_t      int_pin;
    bool        swap_xy;
    bool        invert_x;
    bool        invert_y;
    uint16_t    x_max;
    uint16_t    y_max;
} touch_ft6336u_config_t;
```

### XPT2046 — SPI résistif

```c
/* Board-supplied SPI read callback: sends one 8-bit command, returns 12-bit result */
typedef uint16_t (*touch_xpt2046_read_reg12_fn_t)(uint8_t reg);

typedef struct {
    int8_t                          irq_pin;          /* IRQ GPIO; -1 = not wired           */
    touch_xpt2046_read_reg12_fn_t   read_reg12_fn;    /* board-supplied SPI read callback    */
    uint16_t                        touch_threshold;  /* minimum pressure z to qualify touch */
    bool                            swap_xy;
    bool                            invert_x;
    bool                            invert_y;
    uint16_t                        x_max;            /* panel resolution (not ADC range)    */
    uint16_t                        y_max;
} touch_xpt2046_config_t;
```

---

## Correspondance entre les cartes et les pilotes

| Carte | Pilote tactile | Bus | Notes |
|-------|-------------|-----|-------|
| `esp32_2432s028r` | XPT2046 | SPI partagé avec ILI9341 | Résistif |
| `esp32_3248s035c` | FT5x06 | I2C | Capacitif |
| `esp32_3248s035r` | XPT2046 | SPI partagé avec ST7796 | Résistif; la carte possède `touch_calibrate()` |
| `esp32s3_4827s043c` | FT6336U | I2C | Capacitif |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | Capacitif; 5 points |
| `esp32s3_8048s043c` | GT911 | I2C | Capacitif; 5 points |
| `esp32s3_8048s050c` | GT911 | I2C | Capacitif; 5 points |
| `esp32s3_8048s070c` | GT911 | I2C | Capacitif; 5 points |
| `esp32s3_bzm_tft35_gt911` | GT911 | I2C | Capacitif; le nom de la carte encode le modèle de la puce |
| `esp32s3_hmi43v3` | FT5x06 | I2C | Capacitif |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I2C | Capacitif |
| `pibot_pendant_v1_0` | XPT2046 | SPI partagé avec ILI9341 | Résistif; possède aussi un encodeur / des boutons / un potentiomètre |
| `dlc32_max_lcd` | *(aucun)* | — | Affichage uniquement; aucun `init_touch_controller` présent |
| `fysetc_wifi_pro` | *(aucun)* | — | Aucun affichage ni tactile |

---

## Séquence d'initialisation

La séquence ci-dessous s'applique à toute carte compilée avec `ESP3D_TOUCH_FEATURE=1`.
Elle est exécutée une seule fois depuis `board_init()` avant le démarrage de LVGL.

```mermaid
sequenceDiagram
    participant B as board_init
    participant BUS as Pilote de bus
    participant DRV as touch_xxx_configure
    participant LVGL as LVGL

    B->>BUS: bus_i2c_init ou spi_bus_add_device
    BUS-->>B: ESP_OK

    B->>DRV: touch_xxx_configure avec la structure de configuration
    DRV->>DRV: Valider la configuration et les broches
    DRV->>DRV: Configurer les broches GPIO RST et INT
    note over DRV: Pilotes I2C uniquement
    DRV->>DRV: Réinitialisation matérielle RST LOW 10 ms puis HIGH 10 ms
    DRV->>DRV: Installer le service ISR et ajouter le gestionnaire de broche INT
    DRV->>BUS: Sonder les adresses I2C, écrire les registres de calibration, lire le Chip ID
    DRV->>DRV: Détecter automatiquement x_max et y_max si les valeurs de configuration valent 0
    DRV->>DRV: Appliquer swap_xy aux limites d'axes enregistrées
    DRV-->>B: ESP_OK

    B->>LVGL: lv_indev_create
    B->>LVGL: lv_indev_set_type POINTER
    B->>LVGL: lv_indev_set_read_cb touch_read_cb
    B->>LVGL: lv_timer_set_period 10ms
```

---

## Flux de données de la lecture tactile

LVGL appelle `touch_read_cb()` toutes les 10 ms sur le Core 1. Le rappel interroge le pilote et
traduit le résultat en état de l'appareil d'entrée LVGL, avec une étape d'arbitrage pour le réveil :

```mermaid
flowchart TD
    T["Minuteur de lecture LVGL\n10 ms - Cœur 1"] --> CB["touch_read_cb(indev, data)"]
    CB --> DRV["touch_xxx_read()"]

    DRV --> GATE{Broche INT / IRQ\ncâblée ?}
    GATE -- Aucune broche --> RDBUS["Lire les registres du bus (toujours)"]
    GATE -- "drapeau effacé ET\npas _was_pressed" --> IDLE["Retour non-appuyé\nAucune transaction bus"]
    GATE -- "drapeau positionné OU\n_was_pressed" --> RDBUS

    RDBUS --> PARSE["Analyse des coordonnées brutes\nApplique swap_xy, invert_x, invert_y"]
    PARSE --> DATA["touch_xxx_data_t\n{ is_pressed, x, y }"]

    DATA -- non pressé --> REL["data.state = RELEASED\nSur front de détection du relâchement :\nactivity_process_event()"]

    DATA -- is_pressed --> FIRST{"Premier appui ?\nlast_pressed valait false"}
    FIRST -- Oui --> ACT["activity_process_event()"]
    ACT -- l'affichage dormait --> CONSUMED["data.state = RELEASED\ntouch_consumed_for_wakeup = true"]
    ACT -- l'affichage était réveillé --> LVGLP["data.state = PRESSED\ndata.point = x, y"]

    FIRST -- "Non : appui prolongé" --> CHK{touch_consumed\n_for_wakeup ?}
    CHK -- Oui --> SUPPRESS["data.state = RELEASED"]
    CHK -- Non --> LVGLP
```

---

## Stratégies d'interruption par pilote

Chaque pilote optimise différemment l'utilisation du bus en fonction des garanties matérielles :

```mermaid
graph TD
    subgraph S1["FT5x06 / GT911 - Interruption comme indice strict"]
        A1["ISR : _touch_active = true"] --> B1{"_touch_active ?"}
        B1 -- Non --> C1["Ignorer la lecture du bus (inactif)"]
        B1 -- Oui --> D1["Effacer le drapeau\nLire les registres\nSource de vérité"]
    end

    subgraph S2["FT6336U - Indice hybride + suivi du relâchement"]
        A2["ISR : _touch_active = true"] --> B2{"_touch_active\nOU _was_pressed ?"}
        B2 -- Non --> C2["Ignorer la lecture du bus"]
        B2 -- Oui --> D2["Effacer le drapeau\nLire les registres\nMettre à jour _was_pressed"]
        D2 --> E2{"_was_pressed ?"}
        E2 -- Oui --> B2
        E2 -- Non --> C2
    end

    subgraph S3["XPT2046 - IRQ synchrone + seuil de pression"]
        A3["gpio_get_level(irq_pin)"] --> B3{"Niveau == 0 ?"}
        B3 -- Non --> C3["Ignorer la lecture SPI"]
        B3 -- Oui --> D3["Lire Z1, Z2\nz = Z1 + 4095 - Z2"]
        D3 --> E3{"z >= seuil ?"}
        E3 -- Non --> C3
        E3 -- Oui --> F3["Lire X, Y ADC\n12 bits, 0-4095"]
    end
```

---

## Chaîne de transformation des coordonnées

Tous les pilotes appliquent les transformations dans le même ordre fixe afin de garantir une
sémantique cohérente des axes logiques, quelle que soit l'orientation physique de l'affichage :

```mermaid
flowchart LR
    RAW["x, y bruts\nprovenant du matériel"] --> SWAP{"swap_xy?"}
    SWAP -- Oui --> SWAPD["x, y = y, x"]
    SWAP -- Non --> INVX
    SWAPD --> INVX{"invert_x?"}
    INVX -- "Oui (I2C)" --> INVXD_I2C["x = x_max - x"]
    INVX -- "Oui (SPI)" --> INVXD_SPI["x = 4095 - x"]
    INVX -- Non --> INVY
    INVXD_I2C --> INVY{"invert_y?"}
    INVXD_SPI --> INVY
    INVY -- Oui --> INVYD["y = y_max - y\nou 4095 - y pour XPT2046"]
    INVY -- Non --> LOGICAL
    INVYD --> LOGICAL["x, y logiques\ntransmises à LVGL"]
```

> **L'ordre est essentiel :** `swap_xy` doit précéder `invert_x`/`invert_y` afin que l'inversion
> porte toujours sur l'axe logique après toute rotation, et non sur l'axe physique.

---

## Décisions de conception et contraintes

### Délai d'expiration I2C court (50 ms)

Tous les pilotes I2C utilisent `pdMS_TO_TICKS(50)` pour chaque transaction. Le rappel de lecture
tactile s'exécute dans la tâche LVGL (Core 1). Une transaction I2C bloquée arrêterait tout le
moteur de rendu de l'interface. La limite de 50 ms garantit que LVGL se dégrade proprement en cas
d'erreurs de bus au lieu de verrouiller l'affichage.

### L'interruption comme indice, les registres comme référence

Les contrôleurs capacitifs font passer INT à l'état bas à chaque nouvel événement tactile.
Cependant, le FT6336U ne déclenche pas de manière fiable une interruption au relèvement du doigt.
Utiliser l'interruption uniquement comme indice de réveil — le contenu des registres constituant
l'état définitif — évite de manquer des événements de relâchement. Lorsqu'aucune broche INT n'est
câblée, on recourt à une interrogation pure, sans différence fonctionnelle pour la couche BSP
située au-dessus.

### Bus SPI partagé pour le XPT2046

Le XPT2046 ne dispose d'aucun bus SPI dédié sur les cartes prises en charge — il partage toujours
le bus du contrôleur d'affichage (ajouté via `spi_bus_add_device()`) avec sa propre broche CS.
L'injection du rappel `read_reg12_fn` conserve la logique de gestion du bus dans le code propre à
la carte (là où se trouve la poignée de périphérique SPI) et laisse le pilote totalement
indépendant du bus physique.

### Consommation du tactile lors du réveil

`touch_read_cb()` appelle `activity_process_event()` sur le front montant de chaque appui. Lorsque
le gestionnaire d'activité indique que l'affichage était endormi, le tactile est marqué
`touch_consumed_for_wakeup = true` et écarté de la file d'événements de LVGL pendant tout le cycle
d'appui. Cela évite une action accidentelle de l'interface lorsqu'un utilisateur touche l'écran
uniquement pour le réveiller depuis l'état de mise en veille de l'écran.

### Garde de compilation `ESP3D_TOUCH_FEATURE`

Tout le code lié au tactile dans `board_init.c` est encapsulé dans `#if (ESP3D_TOUCH_FEATURE)`. Les
cartes sans écran tactile (`dlc32_max_lcd`, `fysetc_wifi_pro`) se compilent proprement sans
entraîner l'inclusion d'en-têtes de pilote tactile ni d'enregistrements d'ISR GPIO.

---

## Dépendances

| Dépendance | Rôle |
|-----------|------|
| `driver/i2c` (ESP-IDF) | Transactions I2C pour FT5x06, FT6336U, GT911 |
| `driver/spi_master` (ESP-IDF) | Gestion du périphérique de bus SPI pour le XPT2046 (niveau carte) |
| `driver/gpio` (ESP-IDF) | Configuration des broches RST, INT, IRQ et installation de l'ISR |
| `freertos/task.h` | `vTaskDelay()` pour la temporisation de réinitialisation dans les pilotes I2C |
| `esp3d_log` | Macros de diagnostic `esp3d_log()` / `esp3d_log_e()` |
| [bsp_bus_drivers](bsp_bus_drivers.md) | `bus_i2c_init()` initialise le bus I2C partagé avant la configuration de tout pilote tactile I2C |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | Utilise les pilotes via `init_touch_controller()` et `touch_read_cb()` |

---

## Documentation associée

- [Initialisation de la carte BSP](bsp_bsp_board_initialization.md) — comment `board_init()` appelle
  `init_touch_controller()` et branche `touch_read_cb()` dans LVGL
- [Pilotes de bus BSP](bsp_bus_drivers.md) — `bus_i2c_init()` doit être appelé avant tout pilote
  tactile I2C
- [Pilotes d'affichage SPI BSP](bsp_display_drivers_spi.md) — le XPT2046 partage le bus SPI
  initialisé par le pilote d'affichage ; `spi_bus_add_device()` l'y rattache comme second
  périphérique
- [Événements de contrôle BSP](bsp_bsp_control_events.md) — types d'événements de contrôle par
  carte, enregistrés dans `board_init()` en même temps que la configuration du tactile
- [Architecture des pilotes d'affichage](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — résolution
  physique par rapport à la résolution logique, calculs de rotation et architecture des panneaux
  SPI/RGB
