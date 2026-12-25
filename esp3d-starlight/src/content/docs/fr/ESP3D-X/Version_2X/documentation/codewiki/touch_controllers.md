---
title: "Contrôleurs tactiles"
---

# Contrôleurs tactiles

Le module `touch_controllers` fournit un ensemble unifié de pilotes matériels de bas niveau pour tous les contrôleurs d'écran tactile utilisés dans les SKU de cartes prises en charge. Chaque pilote est autonome, alloué statiquement et expose une API C cohérente afin que le BSP au niveau de la carte puisse l'appeler de la même manière, quel que soit le circuit intégré sous-jacent.

Quatre contrôleurs sont pris en charge :

| Pilote | Technologie | Bus | Cartes |
|---|---|---|---|
| **FT5x06** | Capacitif (I²C) | I²C | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | Capacitif (I²C) | I²C | `pibot_pendant_v1_0` |
| **GT911** | Capacitif (I²C) | I²C | `esp32_3248s035c`, `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_8048_touch_lcd_7` |
| **XPT2046** | Résistif (SPI) | SPI (matériel ou logiciel) | `esp32_2432s028r`, `esp32_3248s035r` |

---

## Architecture

```mermaid
graph TD
    subgraph BSP["Board Support Package (par carte)"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - callback indev LVGL"]
    end

    subgraph BUS["Pilotes de bus"]
        I2C["bus_i2c\n(I²C partagé)"]
        SWSPI["bus_sw_spi\n(bit-bang SPI)"]
        HWSPI["ESP-IDF SPI\n(SPI matériel)"]
    end

    subgraph DRIVERS["Pilotes de contrôleurs tactiles (ce module)"]
        FT5["touch_ft5x06\nI²C capacitif"]
        FT6["touch_ft6336u\nI²C capacitif"]
        GT9["touch_gt911\nI²C capacitif"]
        XPT["touch_xpt2046\nSPI résistif"]
    end

    subgraph LVGL["LVGL (Core 1)"]
        INDEV["lv_indev_t\n(périphérique pointeur)"]
    end

    ACT["activity_manager\n(réveil / expiration de l'écran)"]

    BSP_INIT -->|"init du bus puis configure()"| I2C
    BSP_INIT -->|"init du bus puis configure()"| SWSPI
    BSP_INIT -->|"init du bus puis configure()"| HWSPI
    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    SWSPI --> XPT
    HWSPI -->|"callback read_reg12_fn"| XPT

    BSP_CB -->|"appelle *_read()"| FT5
    BSP_CB -->|"appelle *_read()"| FT6
    BSP_CB -->|"appelle *_read()"| GT9
    BSP_CB -->|"appelle *_read()"| XPT
    BSP_CB -->|"correspond à lv_indev_data_t"| INDEV
    BSP_CB --> ACT
```

Les pilotes se situent entre la couche bus brute et LVGL. Le BSP gère le bus (I²C ou SPI) et l'enregistrement du périphérique d'entrée LVGL ; le pilote gère le protocole au niveau de la puce, le câblage des interruptions GPIO et les transformations de coordonnées.

---

## Structure des sources

```
hardware/common/drivers/
├── touch_ft5x06/
│   ├── touch_ft5x06.c          # Driver implementation
│   ├── touch_ft5x06.h          # Public header
│   └── touch_ft5x06_config.h   # touch_ft5x06_config_t / touch_ft5x06_data_t
├── touch_ft6336u/
│   ├── touch_ft6336u.c
│   ├── touch_ft6336u.h
│   └── touch_ft6336u_config.h
├── touch_gt911/
│   ├── touch_gt911.c
│   ├── touch_gt911.h
│   └── touch_gt911_config.h
└── touch_xpt2046/
    ├── touch_xpt2046.c
    ├── touch_xpt2046.h
    └── touch_xpt2046_config.h

boards/<board>/components/bsp/
├── board_init.c                # init_touch_controller(), touch_read_cb()
└── touch_xpt2046_def.h         # Board-specific SPI read callback (XPT2046 boards only)
```

---

## Unified API

Les quatre pilotes implémentent la même API conceptuelle. Les types sont préfixés par le nom du pilote mais structurellement identiques.

### Configuration

```c
// Configure and initialize the controller.
// Must be called once after the underlying bus is up.
// Returns ESP_OK on success, ESP_ERR_* otherwise.
esp_err_t touch_ft5x06_configure (const touch_ft5x06_config_t  *config);
esp_err_t touch_ft6336u_configure(const touch_ft6336u_config_t *config);
esp_err_t touch_gt911_configure  (const touch_gt911_config_t   *config);
esp_err_t touch_xpt2046_configure(const touch_xpt2046_config_t *config);
```

### Lecture (appelée à chaque tick LVGL depuis `touch_read_cb`)

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

Tous renvoient la même structure logique :

```c
typedef struct {
    bool    is_pressed; // true when a touch is detected
    int16_t x;          // X coordinate (after transforms), -1 when not pressed
    int16_t y;          // Y coordinate (after transforms), -1 when not pressed
} touch_<driver>_data_t;
```

### Désinitialisation

```c
void touch_ft5x06_deinit (void);
void touch_ft6336u_deinit(void);
void touch_gt911_deinit  (void);
void touch_xpt2046_deinit(void);
```

Supprime le gestionnaire d'ISR GPIO (le cas échéant) et réinitialise l'état d'initialisation. Le bus lui-même n'est pas détruit — cela reste de la responsabilité du BSP.

### Accesseurs

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

Renvoient les limites effectives de la résolution tactile **après** toute transformation `swap_xy`. Utilisées par le BSP lorsqu'il convertit les coordonnées tactiles en coordonnées de pixels d'affichage.

---

## Structures de configuration

### Champs communs (tous les pilotes I²C)

| Champ | Type | Description |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Numéro de port I²C ESP-IDF |
| `i2c_clk_speed` | `int` | Fréquence d'horloge I²C en Hz |
| `rst_pin` | `int8_t` | GPIO pour la réinitialisation matérielle, `-1` s'il n'est pas câblé |
| `int_pin` | `int8_t` | GPIO pour l'interruption, `-1` s'il n'est pas câblé |
| `swap_xy` | `bool` | Échange X ↔ Y avant de renvoyer les données |
| `invert_x` | `bool` | Inverse l'axe X (`x_max − x`) |
| `invert_y` | `bool` | Inverse l'axe Y (`y_max − y`) |
| `x_max` | `uint16_t` | Largeur de la résolution tactile; `0` = lu depuis le périphérique |
| `y_max` | `uint16_t` | Hauteur de la résolution tactile; `0` = lu depuis le périphérique |

### Champs spécifiques au pilote

#### `touch_ft5x06_config_t` et `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

Les deux contrôleurs peuvent être configurés en usine (strap) sur des adresses I²C différentes. Le pilote sonde chaque adresse candidate dans l'ordre et utilise la première qui répond.

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`

Le XPT2046 est résistif et repose sur le SPI, sa configuration diffère donc sensiblement :

```c
typedef struct {
    int8_t irq_pin;                              // IRQ pin, -1 if not wired
    touch_xpt2046_read_reg12_fn_t read_reg12_fn; // Board SPI read callback
    uint16_t touch_threshold;                    // Pressure threshold (Z1+4095-Z2)
    bool swap_xy;
    bool invert_x;
    bool invert_y;
    uint16_t x_max;
    uint16_t y_max;
} touch_xpt2046_config_t;
```

Le callback `read_reg12_fn` découple le pilote de la propriété du bus SPI : sur la plupart des cartes, le XPT2046 partage le bus SPI de l'affichage, la transaction doit donc être émise par le code au niveau de la carte. Le callback effectue un transfert SPI de 16 bits et renvoie le résultat ADC de 12 bits.

---

## Détails par pilote

### FT5x06 (capacitif, I²C, adresses de registres sur 8 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant FT5x06
    participant GPIO
    participant I2C_Bus

    BSP->>FT5x06: touch_ft5x06_configure(&cfg)
    FT5x06->>GPIO: Broche INT → OUTPUT, état LOW
    FT5x06->>GPIO: Cycle sur la broche RST (10 ms)
    FT5x06->>GPIO: Broche INT → INPUT, ISR sur front descendant
    FT5x06->>I2C_Bus: Sonde les adresses candidates (écriture des registres de calibration, lecture des ID)
    FT5x06->>I2C_Bus: Lit x/y max en mode TEST_STATE (si absent de la config)
    FT5x06-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>FT5x06: touch_ft5x06_read()
        alt _touch_active == false (broche INT câblée)
            FT5x06-->>BSP: {is_pressed=false}
        else
            FT5x06->>I2C_Bus: Lit le registre TOUCH_POINTS (0x02)
            FT5x06->>I2C_Bus: Lit TOUCH1_XH..YL (4 octets à 0x03)
            FT5x06->>FT5x06: Applique swap_xy / invert_x / invert_y
            FT5x06-->>BSP: {is_pressed, x, y}
        end
    end
```

**Stratégie d'interruption :** l'ISR met `_touch_active = true` (sûr en IRAM, volatile). `read()` saute la transaction I²C lorsque le drapeau est à zéro et qu'une broche INT est câblée. Le drapeau est remis à zéro au début de chaque cycle de lecture.

**Sondage des adresses :** jusqu'à trois adresses candidates sont essayées dans l'ordre. Le pilote écrit les registres de seuil constructeur FT5x06 pendant le sondage ; la première adresse qui acquitte toutes les écritures est retenue.

**Détection automatique des limites :** si `x_max` ou `y_max` vaut `0` dans la configuration, le pilote bascule la puce en `TEST_STATE` (registre `0x00 = 0x40`), lit les limites matérielles dans les registres `0x0C–0x0F`, puis revient à `OP_STATE`.

---

### FT6336U (capacitif, I²C, adresses de registres sur 8 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: RST pin cycle (20 ms low, 300 ms stabilization)
    FT6336U->>I2C_Bus: Ping (read CHIP_ID register)
    FT6336U->>I2C_Bus: Write DEVICE_MODE, THRESHHOLD, TOUCHRATE_ACTIVE
    FT6336U->>GPIO: INT pin → INPUT, falling-edge ISR (if wired)
    FT6336U->>I2C_Bus: Write INTERRUPT_MODE (trigger vs. polling)
    FT6336U->>I2C_Bus: Read VENDOR_ID, CHIP_ID (log only)
    FT6336U-->>BSP: ESP_OK

    loop LVGL tick (Core 1)
        BSP->>FT6336U: touch_ft6336u_read()
        alt No interrupt AND not previously pressed
            FT6336U-->>BSP: {is_pressed=false}
        else
            FT6336U->>I2C_Bus: Burst read 5 regs: TOUCH_POINTS, XH, XL, YH, YL (0x02-0x06)
            FT6336U->>FT6336U: Apply swap_xy / invert_x / invert_y
            FT6336U->>FT6336U: Update _was_pressed state
            FT6336U-->>BSP: {is_pressed, x, y}
        end
    end
```

**Stratégie hybride interruption + interrogation :** le FT6336U ne déclenche pas de manière fiable une interruption de relâchement. Un drapeau `_was_pressed` garantit que les registres sont relus à chaque cycle jusqu'à la confirmation de `touch_points == 0`, ce qui assure une transition de relâchement fiable. Lorsqu'aucune broche INT n'est câblée, le composant est configuré en mode interrogation (`INTERRUPT_MODE = 0`) et toutes les lectures sont inconditionnelles.

---

### GT911 (capacitif, I²C, adresses de registres sur 16 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: Broche INT → OUTPUT, état LOW (strap d'adresse)
    GT911->>GPIO: Cycle sur la broche RST (10 ms)
    GT911->>GPIO: Broche INT → INPUT, ISR sur front descendant
    GT911->>I2C_Bus: Sonde les adresses candidates (lit PRODUCT_ID @ 0x8140)
    GT911->>I2C_Bus: Lit XY_MAX @ 0x8048 (si x_max/y_max == 0)
    GT911-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false (broche INT câblée)
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: Lit l'octet d'état @ 0x814E
            alt status & 0x80 == 0 OU touch_points == 0
                GT911->>I2C_Bus: Écrit 0 à 0x814E (efface l'état)
                GT911-->>BSP: {is_pressed=false}
            else
                GT911->>I2C_Bus: Lit 4 octets de coordonnées @ 0x8150
                GT911->>I2C_Bus: Écrit 0 à 0x814E (efface l'état)
                GT911->>GT911: Applique swap_xy / invert_x / invert_y
                GT911-->>BSP: {is_pressed, x, y}
            end
        end
    end
```

**Sélection d'adresse par strapping :** le GT911 lit le niveau de la broche INT pendant sa séquence de réinitialisation pour choisir entre les adresses I²C `0x5D` et `0x14`. Maintenir INT à l'état bas avant de libérer RST fixe l'appareil à `0x5D`. Après la réinitialisation, la broche est reconfigurée en entrée d'interruption flottante. Le pilote sonde alors les deux adresses candidates pour confirmer celle qui a été sélectionnée.

**Acquittement du registre d'état :** après chaque lecture, le registre `0x814E` doit recevoir la valeur `0x00` pour acquitter les données et réarmer l'interruption. Omettre cette étape provoque le blocage du contrôleur sur les dernières coordonnées rapportées.

---

### XPT2046 (Resistive, SPI)

```mermaid
sequenceDiagram
    participant BSP
    participant XPT2046
    participant GPIO_IRQ
    participant SPI_Callback

    BSP->>XPT2046: touch_xpt2046_configure(&cfg)
    XPT2046->>GPIO_IRQ: Configure IRQ pin as input (level-poll, no ISR)
    XPT2046-->>BSP: ESP_OK

    loop LVGL tick (Core 1)
        BSP->>XPT2046: touch_xpt2046_read()
        alt IRQ pin HIGH (not touched)
            XPT2046-->>BSP: {is_pressed=false}
        else
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z1_READ)
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z2_READ)
            XPT2046->>XPT2046: z = Z1 + 4095 - Z2
            alt z < touch_threshold
                XPT2046-->>BSP: {is_pressed=false}
            else
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_X_READ)
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_Y_READ)
                XPT2046->>XPT2046: Apply swap_xy / invert_x / invert_y
                XPT2046-->>BSP: {is_pressed=true, x (0-4095), y (0-4095)}
            end
        end
    end
```

**Propriété du SPI :** le XPT2046 partage le bus SPI de l'écran sur toutes les cartes connues. Le pilote ne peut pas être propriétaire du bus car l'hôte SPI doit être multiplexé dans le temps. À la place, la carte définit une fonction inline `touch_xpt2046_spi_read_reg12` dans `touch_xpt2046_def.h` et la passe en tant que `read_reg12_fn` dans la configuration.

**Deux stratégies SPI selon les cartes :**
- `esp32_2432s028r` : le XPT2046 est sur son propre bus SPI bit-bangé (logiciel) — le callback délègue vers `bus_sw_spi_read_reg16`.
- `esp32_3248s035r` : le XPT2046 partage un bus SPI matériel avec l'écran — le callback effectue un `spi_device_transmit` brut.

**Coordonnées ADC brutes :** contrairement aux pilotes I²C, le XPT2046 renvoie des valeurs ADC brutes de 12 bits (0–4095). Le `touch_read_cb` du BSP applique un mappage de calibration linéaire (`TOUCH_CALIBRATION_X_MIN/MAX`) pour convertir ces valeurs en coordonnées de pixels de l'écran.

---

## Chaîne de transformation des coordonnées

Les quatre pilotes appliquent en interne la même chaîne de transformation optionnelle, dans cet ordre:

```mermaid
flowchart LR
    RAW["Brut (x, y)\ndepuis le matériel"] --> SWAP
    SWAP{"swap_xy?"} -->|Oui| SWAP_DO["x ↔ y"]
    SWAP -->|Non| INV_X
    SWAP_DO --> INV_X
    INV_X{"invert_x?"} -->|Oui| INV_X_DO["x = x_max − x"]
    INV_X -->|Non| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"invert_y?"} -->|Oui| INV_Y_DO["y = y_max − y"]
    INV_Y -->|Non| DONE["Transformé (x, y)\nrenvoyé au BSP"]
    INV_Y_DO --> DONE
```

Ces transformations gèrent l'orientation physique du montage du panneau. Le BSP peut ensuite appliquer une seconde étape de mise à l'échelle linéaire lorsque la résolution native du contrôleur tactile diffère de la résolution en pixels de l'écran (par ex. `esp32s3_4827s043c` met à l'échelle les coordonnées tactiles natives du GT911 vers les coordonnées en pixels de l'affichage à l'aide de `get_x_max()` / `get_y_max()`).

---

## Modèle d'intégration BSP

Toutes les cartes suivent le même modèle à deux fonctions, quel que soit le pilote sélectionné.

### `init_touch_controller()` — appelé une seule fois depuis `board_init()`

```c
static esp_err_t init_touch_controller(void) {
    // 1. Initialize the bus (I²C or SPI) — owned by the BSP
    esp_err_t ret = bus_i2c_init(I2C_PORT, SDA_PIN, SCL_PIN, I2C_FREQ_HZ);
    if (ret != ESP_OK) { return ret; }

    // 2. Call the driver configure with a board-specific default config struct
    ret = touch_gt911_configure(&touch_gt911_default_config);
    if (ret != ESP_OK) { return ret; }

    return ESP_OK;
}
```

> **Remarque :** `esp32s3_hmi43v3` fait une exception — son FT5x06 partage un bus I²C qui est initialisé ailleurs dans board_init, si bien que `init_touch_controller()` appelle `touch_ft5x06_configure()` directement sans appeler `bus_i2c_init`.

### `touch_read_cb()` — enregistré comme callback du périphérique d'entrée pointeur LVGL

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    static bool last_pressed_state        = false;
    static bool touch_consumed_for_wakeup = false;

    touch_<driver>_data_t touch_data = touch_<driver>_read();

    if (touch_data.is_pressed) {
        if (!last_pressed_state) {
            // Transition: released → pressed
            if (activity_process_event()) {          // Wake-up gate
                data->state   = LV_INDEV_STATE_PRESSED;
                data->point.x = touch_data.x;       // (scaled if needed)
                data->point.y = touch_data.y;
                touch_consumed_for_wakeup = false;
            } else {
                touch_consumed_for_wakeup = true;    // Suppress wake-up press
                data->state = LV_INDEV_STATE_RELEASED;
            }
            last_pressed_state = true;
        } else {
            // Sustain press
            data->state   = touch_consumed_for_wakeup
                                ? LV_INDEV_STATE_RELEASED
                                : LV_INDEV_STATE_PRESSED;
            data->point.x = touch_data.x;
            data->point.y = touch_data.y;
        }
    } else {
        if (last_pressed_state) {
            // Transition: pressed → released
            if (!touch_consumed_for_wakeup) {
                activity_process_event();            // Extend screen-on timer
            }
            last_pressed_state        = false;
            touch_consumed_for_wakeup = false;
        }
        data->state = LV_INDEV_STATE_RELEASED;
    }
}
```

**Consommation du réveil :** la première pression tactile après l'expiration du délai de l'écran est interceptée par `activity_process_event()`, qui réveille l'écran et renvoie `false`. Le BSP masque cette pression à LVGL afin qu'un appui qui ne sert qu'à réveiller l'écran n'active pas non plus un élément d'interface situé sous le doigt.

Ce callback s'exécute sur **la tâche de LVGL (Cœur 1)**. Les fonctions `read()` du pilote sont donc toujours appelées depuis le Cœur 1 et ne doivent pas bloquer plus longtemps que le délai d'expiration I²C (50 ms maximum). Tous les gestionnaires d'ISR sont placés en IRAM (`IRAM_ATTR`) et ne définissent qu'un drapeau volatile — ils n'accèdent jamais directement à l'I²C ou au SPI.

---

## Résumé de la gestion des interruptions

```mermaid
flowchart TB
    subgraph ISR["Contexte ISR (IRAM, quel que soit le cœur)"]
        FLAG["_touch_active = true\n(bool volatile)"]
    end
    subgraph LVGL_TASK["Tâche LVGL - Cœur 1"]
        READ["touch_*_read()"]
        CHECK{"Broche INT câblée ?\n+ drapeau positionné ?\nou _was_pressed ?\n(FT6336U uniquement)"}
        I2C_READ["Lecture du bus I²C / SPI"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["Front descendant GPIO (broche INT/IRQ)"] --> FLAG
    READ --> CHECK
    CHECK -->|"ignorer"| RETURN_EMPTY
    CHECK -->|"lire"| I2C_READ
    I2C_READ --> RETURN_DATA
```

Le **XPT2046** n'a pas d'ISR : la broche IRQ est interrogée de manière synchrone avec `gpio_get_level()` dans `read()` car les contrôleurs résistifs ne verrouillent pas un registre d'état — l'ADC brut doit toujours être lu tant que le doigt appuie encore.

---

## Empreinte mémoire

Tout l'état des pilotes est **alloué statiquement** — aucun `malloc` ni `new` n'est utilisé nulle part dans ce module. Chaque pilote contient :

- Une copie de sa structure `config_t`
- Quelques variables d'état scalaires (`_is_initialized`, `_i2c_addr`, `_x_max`, `_y_max`, `_touch_active`, et pour le FT6336U `_was_pressed`)

Un seul pilote est compilé dans une image firmware donnée (le BSP de chaque carte inclut exactement un composant de pilote tactile), la consommation de RAM est donc celle d'un seul pilote — généralement moins de 64 octets de `.bss`.

---

## Matrice carte-pilote

| Carte | Pilote | Bus | Adresse(s) I²C |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | SPI logiciel | — |
| `esp32_3248s035c` | GT911 | I²C | `0x5D`, `0x14` (détectée) |
| `esp32_3248s035r` | XPT2046 | SPI matériel | — |
| `esp32s3_4827s043c` | GT911 | I²C | `0x5D`, `0x14` (détectée) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I²C | `0x5D`, `0x14` (détectée) |
| `esp32s3_8048s043c` | GT911 | I²C | `0x5D`, `0x14` (détectée) |
| `esp32s3_8048s050c` | GT911 | I²C | `0x5D`, `0x14` (détectée) |
| `esp32s3_8048s070c` | GT911 | I²C | `0x5D`, `0x14` (détectée) |
| `esp32s3_bzm_tft35_gt911` | GT911 | I²C | `0x5D`, `0x14` (détectée) |
| `esp32s3_hmi43v3` | FT5x06 | I²C | `0x38`, `0x3B` (détectée) |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I²C | `0x38`, `0x3B` (détectée) |
| `pibot_pendant_v1_0` | FT6336U | I²C | `0x38` (fixe) |

---

## Documentation associée

- **Initialisation de la carte BSP** (init du bus, enregistrement LVGL, flush de l'affichage) : [bsp_board_initialization.md](bsp_board_initialization.md)
- **Pilotes de bus** (I²C, SPI logiciel) : [bus_drivers.md](bus_drivers.md)
- **Pilotes d'affichage** (pilotes de panneau SPI qui partagent le bus avec le XPT2046) : [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **Architecture des pilotes d'affichage** (types de panneaux, RGB/I80, rotation) : [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Système d'interface LVGL et architecture des écrans** : [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Système d'entrée** (gestionnaire d'activité, délai d'expiration de l'écran, réveil) : [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
