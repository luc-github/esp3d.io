---
title: "Module de bootloader d'usine"
---

# Module de bootloader d'usine

## Introduction

Le module `factory_bootloader` implémente des hooks personnalisés pour le bootloader 2e étage d'ESP-IDF qui permettent un **mode de récupération d'usine déclenché par le matériel** sur toutes les variantes de carte prises en charge. Lorsqu'un bouton de récupération désigné est maintenu enfoncé pendant la mise sous tension, le bootloader sauvegarde de manière transparente les métadonnées de sélection de la partition OTA (`otadata`), les efface pour forcer le démarrage suivant sur l'application d'usine, puis émet une réinitialisation logicielle — le tout avant que l'application utilisateur ne s'exécute.

L'[application d'usine](factory_app.md) restaure ensuite l'`otadata` sauvegardée lors de son propre démarrage, ce qui garantit qu'une coupure d'alimentation effectuée depuis le menu de récupération ramène l'appareil vers le firmware OTA correct au démarrage normal suivant.

Ce module est le point d'entrée du système de récupération d'usine. Il fonctionne de concert avec :
- **[factory_app](factory_app.md)** — l'interface utilisateur de récupération (flash, sélection de partition, mise à jour SD)
- **[factory_tools](factory_tools.md)** — les scripts de flash qui déploient le bundle complet du firmware d'usine
- **[build_system](tools_build_scripts.md)** — les pipelines de build par variante de carte

---

## Architecture de démarrage du système

```mermaid
graph TB
    subgraph "Mise sous tension / Réinitialisation"
        ROM[ROM Bootloader]
    end

    ROM --> BL["Bootloader 2e étage ESP-IDF\n(hooks personnalisés liés)"]

    BL --> BEFORE["bootloader_before_init()\n- réservé, actuellement sans effet"]
    BEFORE --> AFTER["bootloader_after_init()\n- détection du déclencheur de récupération"]

    AFTER -- "Bouton NON enfoncé" --> READ_OTA["Lire otadata\nSélectionner la partition OTA"]
    READ_OTA --> OTA_APP["Application OTA normale\n(app0 / app1)"]

    AFTER -- "Bouton enfoncé\n→ sauvegarde + effacement de otadata\n→ réinitialisation logicielle" --> BL2["Le bootloader s'exécute à nouveau\notadata vide → sélectionne la partition d'usine"]
    BL2 --> FACTORY["Application d'usine\n(partition d'usine)"]

    FACTORY --> RESTORE["restore_otadata_from_backup()\n- premier appel dans app_main"]
    RESTORE --> MENU["Menu de récupération\n(flash / démarrage / mise à jour SD)"]
    MENU -- "L'utilisateur choisit le démarrage OTA" --> OTA_APP

    style ROM fill:#555,color:#fff
    style BL fill:#2a5298,color:#fff
    style BL2 fill:#2a5298,color:#fff
    style FACTORY fill:#8b4513,color:#fff
    style OTA_APP fill:#1a6e1a,color:#fff
```

> **Point clé :** Le bootloader et l'application d'usine coopèrent via un seul secteur flash partagé (le secteur de sauvegarde). Le bootloader y écrit ; l'application d'usine le lit et l'efface. Aucun IPC ni RAM partagée n'est impliqué — uniquement la flash.

---

## Structure du module

Chaque carte fournit les hooks du bootloader en deux emplacements parallèles de son arborescence `Factory/` :

```
boards/<BOARD>/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF bootloader component integration point
└── custom_bootloader/
    └── hooks.c              ← Source-directory copy (used by some build configurations)
```

Les deux fichiers sont fonctionnellement identiques pour une carte donnée. Le chemin `bootloader_components/` est le chemin d'intégration canonique : ESP-IDF détecte et lie automatiquement tout composant placé là lors de la compilation du bootloader.

### Cartes avec ce module

| Carte | Tag du module | Bouton de récupération | Retour du buzzer |
|---|---|---|---|
| `ESP32_S3_WROOM_CAM` | `factory_bootloader` (ce module) | GPIO0 (bouton BOOT) | Non |
| `pibot_pendant_v1_0` | `pibot_pendant_v1_0_bootloader` | BTN3 | Yes |

> Toutes les autres cartes du projet (esp32_3248s035c, esp32s3_8048s043c, etc.) partagent le même mécanisme de récupération mais l'implémentent uniquement dans le [factory_app](factory_app.md) ; elles ne livrent pas de composant bootloader personnalisé. Le module bootloader est spécifique à la carte et compilé séparément du firmware principal.

---

## Architecture du composant

```mermaid
graph LR
    subgraph "hooks.c - custom bootloader"
        BHI["bootloader_hooks_include()"]
        BBI["bootloader_before_init()"]
        BAI["bootloader_after_init()"]
        IBP["is_button_pressed()"]
        BAE["backup_and_erase_otadata()"]
    end

    subgraph "ESP-IDF ROM / HAL - bootloader context only"
        GPIO["gpio_ll_*\nesp_rom_gpio_*"]
        FLASH["esp_rom_spiflash_*"]
        SYS["esp_rom_delay_us()\nesp_rom_software_reset_system()"]
        LOG["ESP_LOGx()"]
    end

    subgraph "PiBot Pendant v1.0 variant only"
        BZT["buzzer_tone()"]
        BSH["beep_short()"]
        BCF["beep_confirm()"]
        BER["beep_error()"]
    end

    BHI -. "linker symbol\nkeeps component linked" .-> BAI
    BAI --> IBP
    IBP --> GPIO
    BAI --> BAE
    BAI --> SYS
    BAE --> FLASH
    BAE --> LOG
    BAI --> BSH
    BAI --> BCF
    BAE --> BER
    BSH --> BZT
    BCF --> BZT
    BZT --> GPIO
```

> **Contraintes du contexte du bootloader :** les hooks personnalisés s'exécutent à l'intérieur du bootloader 2e étage d'ESP-IDF. Pas de FreeRTOS, pas d'allocateur de tas mémoire, pas de pilotes périphériques — seules les fonctions ROM et les API GPIO / SPI-flash au niveau des registres HAL sont disponibles.

---

## Flux du déclencheur de récupération

```mermaid
flowchart TD
    START([bootloader_after_init appelé]) --> INIT_GPIO["Configurer le GPIO du bouton de récupération :\n sélection de la broche · activation de l'entrée · activation du pull-up\n→ délai de stabilisation de 100 ms"]

    INIT_GPIO --> INIT_BUZ{Variante PiBot ?}
    INIT_BUZ -- Oui --> EN_BUZ["gpio_ll_output_enable\nBUZZER_PIN"]
    INIT_BUZ -- Non --> CHECK
    EN_BUZ --> CHECK

    CHECK{"is_button_pressed()?\n5 échantillons × 5 ms\n≥ 3 sur 5 LOW = enfoncé"}
    CHECK -- "Non enfoncé" --> NORMAL([Retour - le démarrage normal continue])
    CHECK -- "Enfoncé" --> BEEP1{PiBot ?}
    BEEP1 -- Oui --> SH["beep_short()\nson de confirmation court"]
    BEEP1 -- Non --> WAIT
    SH --> WAIT

    WAIT["Attendre le relâchement du bouton\nintervalles de 10 ms, max 5 secondes"]
    WAIT --> TO{"Délai dépassé ?"}
    TO -- "≥ 5 s toujours enfoncé" --> ABORT([Abandon - retour au démarrage normal])
    TO -- "Relâché dans les 5 s" --> DELAY1["Délai de 100 ms"]

    DELAY1 --> BACKUP["backup_and_erase_otadata()"]
    BACKUP --> SUCCESS{Réussite ?}
    SUCCESS -- "Erreur à une étape quelconque" --> ERR_BEEP{PiBot ?}
    ERR_BEEP -- Oui --> BEEP_ERR["beep_error()\nson d'erreur"]
    ERR_BEEP -- Non --> RETURN_ERR([Retour - démarrage normal])
    BEEP_ERR --> RETURN_ERR

    SUCCESS -- OK --> BEEP2{PiBot ?}
    BEEP2 -- Oui --> CF["beep_confirm()\n2700 Hz → 3200 Hz deux tons"]
    BEEP2 -- Non --> DELAY2
    CF --> DELAY2["Délai de 200 ms"]
    DELAY2 --> RESET["esp_rom_software_reset_system()"]
    RESET --> REBOOT([Redémarrage - le bootloader sélectionne l'usine])
```

### Algorithme d'anti-rebond du bouton

`is_button_pressed()` prend cinq échantillons GPIO espacés de 5 ms et renvoie `true` seulement si au moins trois d'entre eux lisent LOW. Cette fenêtre de 25 ms filtre le bruit électrique sur la ligne d'entrée sans nécessiter de circuit matériel d'anti-rebond.

```c
static bool is_button_pressed(int pin) {
    int pressed_count = 0;
    for (int i = 0; i < 5; i++) {
        if (gpio_ll_get_level(&GPIO, pin) == 0) { pressed_count++; }
        esp_rom_delay_us(5000);
    }
    return pressed_count >= 3;  // majority vote
}
```

---

## Organisation de la mémoire flash et stratégie de sauvegarde

```mermaid
graph TD
    A["<b>0x0000 - 0x8FFF</b><br/>Bootloader - ROM + 2e étage<br/><i>Hooks personnalisés liés ici</i>"]
    B["<b>0x8000</b><br/>Table des partitions"]
    C["<b>0x9000 - 0xCFFF</b><br/>NVS - NVS de l'application principale"]
    D["<b>0xD000 - 0xEFFF</b><br/>Région de sauvegarde NVS - secteurs A &amp; B"]
    E["<b>⭐ 0xF000 - 0xFFFF  ← SECTEUR DE SAUVEGARDE</b><br/>[entry1 32B] [entry2 32B] [magic 4B] [0xFF reste]<br/><i>Écrit par le bootloader, effacé par l'application d'usine</i>"]
    F["<b>0x10000 - 0x11FFF  ← otadata  (2 × 4 KB)</b><br/>Effacée par le bootloader → force la sélection de la partition d'usine"]
    G["<b>partition d'usine</b><br/>Application de récupération"]
    H["<b>ota_0  (app0)</b><br/>Firmware normal"]
    I["<b>ota_1  (app1)</b><br/>Firmware alternatif - s'il est présent"]

    A --> B --> C --> D --> E --> F --> G --> H --> I

    style A fill:#444,color:#fff
    style B fill:#444,color:#fff
    style E fill:#7a4800,color:#fff
    style F fill:#1a4a1a,color:#fff
    style G fill:#1a1a7a,color:#fff
```

### Disposition du secteur de sauvegarde (à `0xF000`)

| Décalage | Taille | Contenu |
|--------|------|---------|
| `0x000` | 32 B | entrée `otadata` 1 — copie du secteur 1 |
| `0x020` | 32 B | entrée `otadata` 2 — copie du secteur 2 |
| `0x040` | 4 B  | Mot magique `0xAA55AA55` — marqueur de sauvegarde valide |
| `0x044` | reste | `0xFF` — effacé, inutilisé |

Le mot magique est la sentinelle vérifiée par l'application d'usine au démarrage. S'il est absent ou incorrect, aucune restauration n'est tentée et l'application d'usine s'exécute normalement (p. ex., l'utilisateur l'a lancée via une commande de démarrage de partition plutôt que par le déclencheur de récupération).

---

## Cycle de sauvegarde et de restauration des données OTA

```mermaid
sequenceDiagram
    participant User as User
    participant BL as Custom Bootloader
    participant Flash as SPI Flash
    participant FA as Factory App
    participant OTA as OTA Application

    Note over User,OTA: Phase 1 - Recovery triggered (button held at power-on)

    User->>BL: Hold recovery button at power-on
    BL->>Flash: Read otadata[0x10000] → entry1 (32 B)
    BL->>Flash: Read otadata[0x11000] → entry2 (32 B)
    BL->>Flash: Erase backup sector [0xF000]
    BL->>Flash: Write [entry1 | entry2 | 0xAA55AA55] at 0xF000
    BL->>Flash: Erase otadata sector 1 [0x10000]
    BL->>Flash: Erase otadata sector 2 [0x11000]
    BL->>BL: esp_rom_software_reset_system()

    Note over BL,Flash: Bootloader re-runs - empty otadata → selects factory partition

    BL->>FA: Boot Factory Application

    Note over User,OTA: Phase 2 - Factory app startup (restore before any UI)

    FA->>Flash: Read magic at 0xF040
    Flash-->>FA: 0xAA55AA55 → valid backup confirmed
    FA->>Flash: Read entry1 from 0xF000 (32 B)
    FA->>Flash: Read entry2 from 0xF020 (32 B)
    FA->>Flash: Erase otadata sector 1 [0x10000]
    FA->>Flash: Erase otadata sector 2 [0x11000]
    FA->>Flash: Write entry1 → 0x10000
    FA->>Flash: Write entry2 → 0x11000
    FA->>Flash: Erase backup sector [0xF000]  ← clears marker

    Note over User,OTA: Phase 3 - Recovery menu interaction

    FA->>User: Show recovery menu
    alt User flashes new firmware via SD card
        User->>FA: Select "SD → app0" / "SD → app1"
        FA->>Flash: Write new firmware to OTA partition
    else User selects a partition to boot
        User->>FA: Select "Boot app0" / "Boot app1"
    end
    FA->>OTA: esp_restart() → bootloader reads restored otadata → boots correct OTA app

    Note over Flash: Backup sector cleared - no spurious restore on next power-on
```

---

## Référence des fonctions

### `bootloader_hooks_include()`

```c
void bootloader_hooks_include(void);
```

Fonction vide dont le seul but est d'empêcher le linker d'écarter le composant bootloader personnalisé. L'étape de linkage du bootloader ESP-IDF supprime silencieusement les fichiers objets qui ne contiennent aucun symbole référencé. Cette fonction est déclarée `extern` dans l'en-tête des hooks du bootloader ESP-IDF ; la référencer par son nom fait entrer toute l'unité de traduction dans le linkage.

---

### `bootloader_before_init()`

```c
void bootloader_before_init(void);
```

Appelée par le bootloader 2e étage d'ESP-IDF **avant** toute initialisation de périphérique matériel. Actuellement sans effet, elle est réservée à un usage futur, tel qu'une configuration anticipée de l'horloge ou une séquence de mise sous tension des rails d'alimentation.

---

### `bootloader_after_init()`

```c
void bootloader_after_init(void);
```

Appelée par le bootloader **après** l'achèvement de toute l'initialisation matérielle standard. C'est le point d'entrée principal du déclencheur de récupération. Étapes :

1. Configure le GPIO du bouton de récupération en entrée avec pull-up interne.
2. Active éventuellement la sortie GPIO du buzzer (variante PiBot uniquement).
3. Attend 100 ms que la tension du pull-up se stabilise.
4. Échantillonne le bouton avec `is_button_pressed()`.
5. S'il n'est pas enfoncé → retour immédiat (le chemin de démarrage normal continue).
6. S'il est enfoncé → attend son relâchement (max 5 s), puis appelle `backup_and_erase_otadata()` et émet `esp_rom_software_reset_system()`.

---

### `is_button_pressed(pin)`

```c
static bool is_button_pressed(int pin);           // ESP32-S3-WROOM-CAM variant
static bool is_button_pressed(gpio_num_t pin);    // PiBot Pendant v1.0 variant
```

Renvoie `true` si la broche GPIO indiquée lit LOW dans au moins 3 des 5 échantillons pris à 5 ms d'intervalle. Logique de bouton actif bas ; le GPIO doit être configuré en entrée avec pull-up avant l'appel.

---

### `backup_and_erase_otadata()`

```c
static void backup_and_erase_otadata(void);
```

Routine principale de manipulation de la flash, utilisant les API ROM SPI-flash (disponibles dans le contexte du bootloader). Opérations effectuées dans l'ordre :

| Étape | API ROM | Adresse flash |
|------|---------|---------------|
| Lecture de l'entrée 1 de `otadata` | `esp_rom_spiflash_read` | `0x10000` (32 B) |
| Lecture de l'entrée 2 de `otadata` | `esp_rom_spiflash_read` | `0x11000` (32 B) |
| Effacement du secteur de sauvegarde | `esp_rom_spiflash_erase_sector` | secteur `0xF` → `0xF000` |
| Écriture de la sauvegarde + magic | `esp_rom_spiflash_write` | `0xF000` (4096 B) |
| Effacement du secteur 1 de `otadata` | `esp_rom_spiflash_erase_sector` | secteur `0x10` → `0x10000` |
| Effacement du secteur 2 de `otadata` | `esp_rom_spiflash_erase_sector` | secteur `0x11` → `0x11000` |

Chaque étape est vérifiée indépendamment. En cas d'échec, la fonction journalise l'erreur et (sur PiBot) émet `beep_error()`, puis retourne prématurément — en laissant `otadata` intacte et en permettant un démarrage normal propre.

---

### PiBot Pendant v1.0 — utilitaires du buzzer

Ces fonctions n'existent que dans la variante `pibot_pendant_v1_0_bootloader`. Elles utilisent du bit-banging GPIO direct — aucune minuterie matérielle, aucun périphérique PWM — ce qui est compatible avec l'environnement d'exécution du bootloader.

#### `buzzer_tone(frequency, duration_ms)`

```c
static void buzzer_tone(uint32_t frequency, uint32_t duration_ms);
```

Génère une onde carrée sur `BUZZER_PIN` en basculant le GPIO à la fréquence demandée pendant la durée demandée. Demi-période = `1 000 000 / (2 × frequency)` µs. Synchronisation via `esp_rom_delay_us()`.

#### `beep_short()`

Une seule tonalité brève, jouée lorsque l'appui sur le bouton de récupération est confirmé pour la première fois. Fournit à l'utilisateur un accusé de réception sonore immédiat indiquant que le geste a été reconnu.

#### `beep_confirm()`

Séquence ascendante à deux tonalités — 2700 Hz puis 3200 Hz avec un intervalle de 100 ms — jouée après que `otadata` a été sauvegardée et effacée avec succès. Indique que la séquence de retour en mode usine est engagée.

#### `beep_error()`

Tonalité d'erreur jouée en cas d'échec de lecture/écriture flash dans `backup_and_erase_otadata()`. Indique que la séquence de récupération n'a pas pu se terminer et que le système reviendra à un démarrage normal.

---

## Comparaison des variantes de carte

| Propriété | `ESP32_S3_WROOM_CAM` | `pibot_pendant_v1_0` |
|---|---|---|
| Étiquette de module | `factory_bootloader` | `pibot_pendant_v1_0_bootloader` |
| Bouton de récupération | GPIO0 (BOOT, actif bas) | BTN3 (GPIO, actif bas) |
| Buzzer | Aucun | Oui — bit-bang GPIO |
| Bip à l'appui sur le bouton | — | `beep_short()` |
| Bip après une sauvegarde réussie | — | `beep_confirm()` |
| Bip en cas d'erreur flash | — | `beep_error()` |
| Affichage pendant la récupération | Aucun (carte sans écran) | ILI9341 (via l'application d'usine) |
| CSV de partitions | `partitions_16mb.csv` | CSV propre à la carte |

---

## Constantes de configuration

Définies dans le fichier `hooks.c` de chaque carte. **Doivent** rester synchronisées avec le CSV de la table de partitions de la carte.

| Constante | Valeur | Description |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | Unité d'effacement de la flash — 4096 B |
| `BOOT_BUTTON_PIN` | `0` (WROOM-CAM) | Broche GPIO pour le déclenchement de la récupération |
| `OTADATA_OFFSET` | `0x10000` | Adresse de début de la partition `otadata` |
| `OTADATA_SECTOR_1` | `0x10` | Index du secteur flash — entrée 1 de `otadata` |
| `OTADATA_SECTOR_2` | `0x11` | Index du secteur flash — entrée 2 de `otadata` |
| `OTADATA_BACKUP_OFFSET` | `0xF000` | Adresse de début du secteur de sauvegarde |
| `OTADATA_BACKUP_SECTOR` | `0xF` | Index du secteur flash — sauvegarde |
| `OTADATA_ENTRY_SIZE` | `32` | Taille d'une entrée `otadata` en octets |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Décalage du mot magique dans le secteur de sauvegarde |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valeur sentinelle de sauvegarde valide |
| `RELEASE_TIMEOUT_US` | `5 000 000` | Attente maximale du relâchement du bouton (5 s) |
| `POLL_INTERVAL_US` | `10 000` | Période d'interrogation du bouton (10 ms) |

---

## Intégration — ajout d'une nouvelle carte

Pour ajouter la récupération par bootloader d'usine à une nouvelle carte :

1. **Créez le répertoire du composant :**
   ```
   boards/<NEW_BOARD>/Factory/bootloader_components/custom_bootloader/
   ```

2. **Copiez `hooks.c`** depuis la variante existante la plus proche et mettez à jour :
   - La constante GPIO du bouton de récupération, pour qu'elle corresponde au matériel de la carte.
   - `OTADATA_OFFSET` et `OTADATA_BACKUP_OFFSET`, pour qu'ils correspondent au CSV de partitions de la nouvelle carte.
   - Ajoutez les utilitaires `buzzer_tone()` / `beep_*()` si la carte possède un buzzer.

3. **Ajoutez `CMakeLists.txt`** dans `custom_bootloader/` :
   ```cmake
   idf_component_register(SRCS "hooks.c" INCLUDE_DIRS ".")
   ```

4. **Vérifiez le CSV de partitions** — l'adresse du secteur de sauvegarde ne doit pas chevaucher une partition définie par l'application.

5. **Mettez à jour l'application d'usine** (`main.c`) pour qu'elle utilise les mêmes valeurs `OTADATA_BACKUP_OFFSET` et `BACKUP_MAGIC`, afin que `restore_otadata_from_backup()` puisse localiser la sauvegarde écrite par le bootloader.

6. **Déployez** à l'aide des scripts des outils d'usine de la carte — voir [factory_tools](factory_tools.md) pour les utilitaires `flash_all.py` et `flash_factory.py`.

---

## Propriétés de sécurité

| Propriété | Comment elle est garantie |
|---|---|
| Aucune perte de données si le bouton reste appuyé trop longtemps | Délai de relâchement (5 s) : s'il n'est pas relâché, `backup_and_erase_otadata()` n'est jamais appelée |
| Aucune perte de données en cas d'erreur flash | Chaque opération flash est vérifiée indépendamment ; la fonction retourne prématurément avant que `otadata` ne soit effacée |
| Démarrage usine idempotent | Le secteur de sauvegarde est vidé par l'application d'usine après une restauration réussie ; entrer à nouveau en mode usine sans appui sur le bouton ne trouve aucun mot magique valide et ignore la restauration |
| Aucune dépendance à FreeRTOS / au tas mémoire | Seules les fonctions ROM SPI-flash et de délai ROM sont utilisées — valides dans le contexte du bootloader |
| Alignement des partitions | Les constantes de `hooks.c` doivent refléter le CSV ; les écarts sont détectés lors de la mise en service de la carte |

---

## Documentation associée

- [factory_app.md](factory_app.md) — menu de récupération, `restore_otadata_from_backup()`, flux de travail de flashage SD
- [factory_tools.md](factory_tools.md) — scripts de déploiement `flash_all.py` et `flash_factory.py`
- [build_system.md](tools_build_scripts.md) — pipeline de build par variante de carte
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — variante de bootloader PiBot Pendant v1.0 avec support du buzzer


## Documents de conception (dépôt)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
