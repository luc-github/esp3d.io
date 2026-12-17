---
title: "PiBot Pendant v1.0 — Bootloader personnalisé"
---

# PiBot Pendant v1.0 — Bootloader personnalisé

## Aperçu

Le module `pibot_pendant_v1_0_bootloader` implémente des **hooks personnalisés du bootloader ESP-IDF** pour le matériel PiBot CNC Pendant v1.0. Sa seule responsabilité est de permettre une **récupération d'usine déclenchée par le matériel**, sans aucun PC hôte ni connexion série.

Lorsque l'appareil s'allume avec **BTN3 (GPIO17) maintenu enfoncé**, le bootloader intercepte la séquence de démarrage, sauvegarde les données de routage OTA actuelles dans un secteur de flash réservé, efface les données OTA actives afin que le bootloader ESP-IDF sélectionne la partition d'usine au démarrage suivant, puis effectue une réinitialisation logicielle. Une fois le bouton relâché, l'appareil démarre directement dans l'[application d'usine](pibot_pendant_v1_0_factory_app.md), qui restaure les données de routage OTA depuis la sauvegarde — ainsi, un cycle d'alimentation ultérieur revient à la partition OTA qui tournait avant la récupération.

Ce module fonctionne **avant le démarrage de FreeRTOS** et n'utilise donc que des primitives au niveau du ROM (`esp_rom_*`, `gpio_ll_*`). Pas de pilotes IDF, pas de LVGL, pas de tas.

---

## Structure des sources du module

```
boards/pibot_pendant_v1_0/Factory/
├── bootloader_components/
│   └── custom_bootloader/
│       └── hooks.c          ← ESP-IDF v5 component integration path
└── custom_bootloader/
    └── hooks.c              ← Legacy integration path (identical logic)
```

Les deux fichiers implémentent exactement la même logique. Le chemin **`bootloader_components/`** est la méthode d'intégration recommandée actuellement par ESP-IDF 5.x (placé à côté du projet principal sous forme de composant). Le chemin **`custom_bootloader/`** est l'ancienne méthode. Les deux sont conservés pour prendre en charge différentes configurations de build.

---

## Architecture

### Position dans la séquence de démarrage

```
Power-on / Reset
      │
      ▼
ESP32 ROM Bootloader
      │
      ▼
Custom Bootloader binary @ 0x1000
      ├── bootloader_before_init()   [reserved / no-op]
      │
      ├── IDF Bootloader Init (flash, clock, etc.)
      │
      └── bootloader_after_init()    ← custom hook fires here
            │
            ├── BTN3 not held ──► IDF Partition Selection via otadata
            │                           │
            │                           ├── otadata valid ──► OTA App Partition (main firmware)
            │                           └── otadata erased ──► Factory Partition
            │
            └── BTN3 held ──► Recovery Sequence
                                    │
                                    └── Software Reset ──► (loop back to bootloader)
                                                                 │
                                                                 └── Factory Partition
                                                                       │
                                                                       └── Factory App restores otadata backup
```

### Relations entre les composants

```
┌─────────────────────────────────────────────────────────┐
│              Bootloader Space (before FreeRTOS)         │
│                                                         │
│  hooks.c                                                │
│  bootloader_after_init()                                │
│       │                                                 │
│       ├── is_button_pressed()  ← GPIO17 (BTN3)         │
│       ├── buzzer_tone / beep_* ← GPIO26 (Buzzer)       │
│       └── backup_and_erase_otadata()                    │
│                 │                                       │
└─────────────────┼───────────────────────────────────────┘
                  │  ROM SPI flash ops
                  ▼
┌──────────────────────────────────────────────────┐
│                SPI Flash Layout                  │
│                                                  │
│  otadata       @ 0x10000  (2 × 4 KB sectors)    │
│  Backup sector @ 0xB000   (4 KB — copy + magic) │
│  Partition table @ 0xC000                        │
└──────────────────────┬───────────────────────────┘
                       │
                       ▼  (after reset → factory boots)
┌──────────────────────────────────────────────────┐
│            Factory App (app_main)                │
│  restore_otadata_from_backup()                   │
│    reads magic from 0xB000                       │
│    restores otadata @ 0x10000                    │
│    erases backup sector                          │
└──────────────────────────────────────────────────┘
```

---

## Disposition de la mémoire flash

Le bootloader et son secteur de sauvegarde doivent être placés avec soin afin d'éviter tout chevauchement avec la table de partitions ou une partition de données quelconque. Les contraintes sont documentées en clair dans `hooks.c` et résumées ci-dessous.

```
Address         Contents
────────────────────────────────────────────────────────────
0x1000          Bootloader start
0x1000–0x5980   Bootloader binary (~18 KB, 0x4980 bytes)
0x6000–0xAFFF   Free gap (no content, all 0xFF)
0xB000          ◄── OTA data BACKUP sector (4 KB)
                    [0x000] otadata entry 1 copy  (32 B)
                    [0x020] otadata entry 2 copy  (32 B)
                    [0x040] magic 0xAA55AA55      ( 4 B)
                    [0x044–0xFFF] 0xFF (erased)
0xC000          Partition table
0xD000          NVS (first data partition)
  ...
0x10000         otadata  (2 × 4 KB = 8 KB, 2 sectors)
0x12000         factory partition
  ...           OTA_0 / OTA_1 partitions
```

### Contraintes du secteur de sauvegarde

| Contrainte | Valeur / Raison |
|---|---|
| **Adresse minimale** | `≥ 0x6000` — doit se situer après la fin du binaire du bootloader (~0x5980) |
| **Adresse maximale** | `≤ 0xB000` — doit se situer avant la table de partitions à 0xC000 (sauvegarde + 4 KB ≤ 0xC000) |
| **Alignement** | Doit être aligné sur 4 KB (limite de secteur de flash) |
| **Hors partitions** | La variable `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` d'ESP-IDF (par défaut) interrompt les écritures vers les adresses de partitions connues. 0xB000 se trouve avant la NVS à 0xD000, c'est donc sûr. |
| **Décalage retenu** | **0xB000** (satisfait toutes les contraintes pour la disposition 8 MB de pibot_pendant_v1_0) |

> ⚠️ **Avertissement de portage** : lors de l'adaptation à une autre carte, recalculez `OTADATA_BACKUP_OFFSET` à partir de la taille réelle du binaire du bootloader et de `CONFIG_PARTITION_TABLE_OFFSET`. La **même valeur doit être définie de façon identique** dans `hooks.c` (bootloader) et dans `main.c` (application d'usine).

> ⚠️ **Exigence de configuration du SDK** : le sdkconfig de l'application d'usine **doit** définir `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` afin que `esp_flash_erase_region()` puisse effacer le secteur de sauvegarde (situé sous la première partition). Voir `sdkconfig.8mb` et `docs/Factory/factory_app_technical_doc.md`.

---

## Séquence de récupération (flux détaillé)

```
[Power-on, BTN3 held]

bootloader_after_init()
  │
  ├── Configure GPIO26 output (buzzer)
  ├── Configure GPIO17 input + pull-up (BTN3)
  ├── wait 100 ms  (pull-up stabilise)
  │
  ├── is_button_pressed(GPIO17)?  ← 5 samples over 25 ms, need ≥ 3 LOW
  │       │
  │       └── NO → return   (normal boot, nothing modified)
  │
  ├── beep_short()           2700 Hz, 100 ms
  │
  ├── Poll every 10 ms, max 5 s:
  │       is_button_pressed(GPIO17)?
  │           YES → keep waiting
  │           NO  → proceed
  │
  ├── Held > 5 s? → HOOK_LOGW, return  (abort, normal boot)
  │
  ├── wait 100 ms
  │
  ├── backup_and_erase_otadata()
  │       ├── Read otadata sector 1 @ 0x10000  (32 B)
  │       ├── Read otadata sector 2 @ 0x11000  (32 B)
  │       ├── Erase backup sector   @ 0xB000
  │       ├── Write backup sector   @ 0xB000   (entry1 + entry2 + magic)
  │       ├── Erase otadata sector 1 @ 0x10000
  │       └── Erase otadata sector 2 @ 0x11000
  │
  ├── beep_confirm()          2700 Hz 150 ms + 100 ms silence + 3200 Hz 150 ms
  ├── wait 200 ms
  └── esp_rom_software_reset_system()

[Second boot — otadata all 0xFF]

bootloader selects factory partition
  │
  └── Factory App (app_main)
        ├── Read magic @ 0xB040 → 0xAA55AA55 (valid backup)
        ├── Restore otadata entry1 → 0x10000
        ├── Restore otadata entry2 → 0x11000
        └── Erase backup sector @ 0xB000  (invalidate)

[Normal factory UI — user can power off safely]
[Next power cycle → OTA partition restored]
```

---

## Référence de l'API

Toutes les fonctions sont `static` (privées au module), à l'exception des trois points d'entrée de hooks ESP-IDF. Aucun fichier d'en-tête n'est publié ; les hooks sont appelés par le framework du bootloader IDF par convention de nom.

### Points d'entrée des hooks du bootloader

#### `void bootloader_hooks_include(void)`

**Objet** : symbole visible par l'éditeur de liens, requis par le mécanisme de hooks personnalisés du bootloader ESP-IDF. Appeler cette fonction force l'éditeur de liens à inclure le fichier objet des hooks. Ne contient aucune logique.

---

#### `void bootloader_before_init(void)`

**Objet** : appelée par le framework du bootloader IDF **avant** toute initialisation matérielle. Actuellement réservée à un usage futur (corps vide).

**Moment de l'appel** : avant l'initialisation de l'horloge, de la flash ou des GPIO.

---

#### `void bootloader_after_init(void)`

**Objet** : point d'entrée principal du hook. Appelée **après** que le bootloader IDF a terminé sa propre initialisation matérielle. Implémente la logique complète de déclenchement de la récupération.

**Séquence** :
1. Activez GPIO26 en sortie (buzzer).
2. Activez GPIO17 en entrée avec pull-up (BTN3).
3. Attendez 100 ms que la pull-up se stabilise.
4. Échantillonnez GPIO17 ; s'il n'est pas enfoncé → retour immédiat (démarrage normal).
5. S'il est enfoncé → `beep_short()`, attendez son relâchement (max 5 s).
6. S'il reste enfoncé plus de 5 s → `HOOK_LOGW`, abandon → retour (démarrage normal).
7. `backup_and_erase_otadata()` → `beep_confirm()` → réinitialisation logicielle.

**Contraintes** : ne doit utiliser aucune API de pilote IDF, FreeRTOS, allocation de tas ou LVGL. N'utilise que les primitives `esp_rom_*` et `gpio_ll_*`.

---

### Fonctions internes

#### `static bool is_button_pressed(gpio_num_t pin)`

**Objet** : lecture du bouton avec anti-rebond. Échantillonne le GPIO 5 fois sur 25 ms et retourne `true` si au moins 3 échantillons sont à l'état BAS (boutons actifs à l'état bas, pull-up activée).

| Paramètre | Description |
|---|---|
| `pin` | Numéro du GPIO à échantillonner |

**Retourne** : `true` si le bouton est considéré comme enfoncé (vote majoritaire).

**Pourquoi un anti-rebond au niveau ROM** : à l'étape du bootloader, aucune interruption ni aucun filtre matériel n'est disponible. Le vote majoritaire sur 5 échantillons répartis sur 25 ms élimine les rebonds de contact et les glitches courts sans nécessiter de périphérique timer.

---

#### `static void backup_and_erase_otadata(void)`

**Objet** : lit les deux secteurs otadata depuis la flash, les écrit avec un marqueur magique dans le secteur de sauvegarde à `OTADATA_BACKUP_OFFSET`, puis efface les secteurs otadata actifs. Une fois cette fonction terminée, le bootloader IDF (lors du redémarrage suivant) trouvera des otadata vides et reviendra à la partition d'usine.

**Opérations flash** (toutes via `esp_rom_spiflash_*`) :

| Étape | Opération | Adresse |
|---|---|---|
| 1 | Lire l'entrée otadata 1 (32 B) | `0x10000` |
| 2 | Lire l'entrée otadata 2 (32 B) | `0x11000` |
| 3 | Effacer le secteur de sauvegarde (4 KB) | `0xB000` |
| 4 | Écrire le secteur de sauvegarde (entry1 + entry2 + magic) | `0xB000` |
| 5 | Effacer le secteur otadata 1 (4 KB) | `0x10000` |
| 6 | Effacer le secteur otadata 2 (4 KB) | `0x11000` |

**Gestion des erreurs** : tout échec SPI du ROM déclenche `beep_error()` (400 Hz, 500 ms) et un retour anticipé. La fonction ne réinitialise **pas** ; la séquence de récupération de l'appelant est abandonnée et un démarrage normal se poursuit.

**Disposition du secteur de sauvegarde** (dans un seul secteur de 4 KB à 0xB000) :

```
Offset  Size  Content
0x000   32 B  otadata entry 1 copy
0x020   32 B  otadata entry 2 copy
0x040    4 B  magic marker: 0xAA55AA55
0x044  rest   0xFF (erased flash)
```

---

#### `static void buzzer_tone(uint32_t frequency, uint32_t duration_ms)`

**Objet** : pilote de buzzer à onde carrée en bit-banging. Bascule GPIO26 à la fréquence demandée pendant la durée demandée, à l'aide de boucles d'attente active `esp_rom_delay_us`.

| Paramètre | Description |
|---|---|
| `frequency` | Fréquence de la tonalité en Hz |
| `duration_ms` | Durée de la tonalité en millisecondes |

**Pourquoi du bit-banging** : les périphériques LEDC et RMT ne sont pas encore initialisés à l'étape du bootloader. `esp_rom_delay_us` est la seule primitive de temporisation disponible.

---

#### `static void beep_short(void)`

Joue une courte tonalité d'accusé de réception : **2700 Hz pendant 100 ms**. Déclenchée immédiatement dès que BTN3 est détecté enfoncé, ce qui fournit un retour sonore indiquant que le mode de récupération a été engagé.

#### `static void beep_confirm(void)`

Joue une confirmation bi-ton : **2700 Hz pendant 150 ms**, 100 ms de silence, **3200 Hz pendant 150 ms**. Jouée après la réussite de `backup_and_erase_otadata()`, juste avant la réinitialisation logicielle.

---

#### `static void beep_error(void)` *(interne)*

Joue une tonalité d'erreur grave : **400 Hz pendant 500 ms**. Jouée en cas d'échec de lecture/écriture de la flash dans `backup_and_erase_otadata()`.

---

## Affectation des broches matérielles

| Signal | GPIO | Sens | Notes |
|---|---|---|---|
| Buzzer | GPIO26 | Sortie | Onde carrée générée par bit-banging |
| BTN3 | GPIO17 | Entrée | Actif à l'état bas, pull-up interne activé |
| BTN1 | GPIO4 | — | **Non utilisé au démarrage** — GPIO4 est une broche de strapping sur ESP32 ; l'utiliser au stade du bootloader risque de modifier le mode de démarrage |
| BTN2 | GPIO16 | — | Non utilisé par le bootloader |

---

## Journalisation

Le bootloader s'exécute avant que le système de journalisation standard d'ESP-IDF ne soit disponible. Les macros `ESP_LOG*` sont supprimées par `CONFIG_BOOTLOADER_LOG_LEVEL_NONE`. Ce module définit ses propres wrappers légers autour de `esp_rom_printf` :

| Macro | Toujours affichée | Contrôlée par `FACTORY_LOG_LEVEL` |
|---|---|---|
| `HOOK_LOGE` | ✅ Erreurs | — |
| `HOOK_LOGW` | ✅ Avertissements | — |
| `HOOK_LOGI` | — | ✅ défini via `ENABLE_FACTORY_DEBUG_LOG` dans CMakeLists.txt |

`FACTORY_LOG_LEVEL` vaut par défaut `0` (journaux info supprimés). Activez la sortie de débogage en définissant `ENABLE_FACTORY_DEBUG_LOG=1` dans le `CMakeLists.txt` de la carte.

---

## Constantes principales

| Constante | Valeur | Description |
|---|---|---|
| `FLASH_SECTOR_SIZE` | `0x1000` | 4 KB — définie localement; non disponible dans le contexte du bootloader |
| `BUZZER_PIN` | `GPIO_NUM_26` | Sortie buzzer |
| `BUTTON_3_PIN` | `GPIO_NUM_17` | Bouton de déclenchement de la récupération |
| `OTADATA_OFFSET` | `0x10000` | Début de l'otadata dans la flash — doit correspondre à la table de partitionnement |
| `OTADATA_SECTOR_1` | `0x10` (16) | Index du secteur de l'entrée otadata 1 |
| `OTADATA_SECTOR_2` | `0x11` (17) | Index du secteur de l'entrée otadata 2 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Secteur de sauvegarde réservé — **doit correspondre au `main.c` de l'application d'usine** |
| `OTADATA_BACKUP_SECTOR` | `0x0B` (11) | Index du secteur de sauvegarde |
| `OTADATA_ENTRY_SIZE` | `32` | Taille d'une entrée otadata (octets) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset du marqueur magique dans le secteur de sauvegarde |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valeur magique — signale une sauvegarde valide à l'application d'usine |
| `RELEASE_TIMEOUT_US` | `5,000,000` | Attente maximale de 5 s du relâchement du bouton |
| `POLL_INTERVAL_US` | `10,000` | Intervalle d'interrogation de 10 ms pendant l'attente |

---

## Relation avec l'application d'usine

Le bootloader et l'application d'usine forment un **protocole de récupération en deux phases**. Le bootloader écrit la sauvegarde et déclenche le démarrage de l'application d'usine ; l'application d'usine lit la sauvegarde et rétablit le routage OTA avant d'afficher la moindre interface.

```
Custom Bootloader                    Flash @ 0xB000         Factory App
─────────────────                    ──────────────         ───────────
Write otadata copy
  + magic 0xAA55AA55  ─────────────►
Erase live otadata
  @ 0x10000
Software reset

                                                    Read magic @ 0xB040
                                                    magic == 0xAA55AA55 ─► YES
                                                    Restore entry1 @ 0x10000
                                                    Restore entry2 @ 0x11000
                                                    Erase backup  @ 0xB000
                                                    (User can power off safely)
                                                    (Next boot → OTA partition)
```

Voir [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) pour l'implémentation de `restore_otadata_from_backup` dans `main.c`.

---

## Voies d'intégration

Le module fournit deux dispositions de répertoires correspondant à deux méthodes d'intégration ESP-IDF :

### `bootloader_components/custom_bootloader/` (actuelle, ESP-IDF 5.x)

Placé comme **composant** à côté du projet de l'application d'usine. ESP-IDF le détecte automatiquement et lie les hooks dans le binaire du bootloader au moment de la compilation. Recommandé pour les projets ESP-IDF 5.x.

### `custom_bootloader/` (ancien)

L'ancienne approche ESP-IDF : un répertoire `custom_bootloader` à la racine du projet. Utilisée par ESP-IDF 4.x. Conservée pour la compatibilité.

Les deux voies se compilent et se lient de manière identique ; choisissez en fonction de la version d'ESP-IDF utilisée.

---

## Comparaison avec les bootloaders d'autres cartes

La carte `ESP32_S3_WROOM_CAM` utilise un schéma de hooks de bootloader structurellement identique (`backup_and_erase_otadata`, `is_button_pressed`, `bootloader_after_init`) mais sans les fonctions de retour par buzzer. Le bootloader pibot_pendant_v1_0 étend cette base avec un retour audio adapté au buzzer physique du boîtier de commande.

| Fonctionnalité | ESP32_S3_WROOM_CAM | pibot_pendant_v1_0 |
|---|---|---|
| `bootloader_before_init` | ✅ (no-op) | ✅ (no-op) |
| `bootloader_after_init` | ✅ | ✅ |
| `backup_and_erase_otadata` | ✅ | ✅ |
| `is_button_pressed` | ✅ | ✅ |
| `buzzer_tone` / `beep_*` | ❌ | ✅ (GPIO26) |
| GPIO du bouton de récupération | spécifique à la carte | GPIO17 (BTN3) |

---

## Notes de compilation

- **Cible** : ESP32 (Xtensa LX6 double cœur), 8 MB de flash SPI
- **Version d'ESP-IDF** : 5.x
- **Taille du binaire du bootloader** : ~18 816 octets (~0x4980) — détermine l'adresse minimale du secteur de sauvegarde
- **Offset de la table de partitionnement** : `CONFIG_PARTITION_TABLE_OFFSET = 0xC000`
- **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** doit être défini dans le sdkconfig de l'**application d'usine** (pas dans celui du sdkconfig du bootloader). Voir `sdkconfig.8mb`.
- Journalisation de débogage : définissez `ENABLE_FACTORY_DEBUG_LOG=1` dans `boards/pibot_pendant_v1_0/Factory/CMakeLists.txt`

---

## Modules associés

| Module | Rôle |
|---|---|
| [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) | Application d'usine : restaure la sauvegarde de l'otadata, fournit une interface de mise à jour SD et de gestion des partitions |
| [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | Board Support Package : pilotes LVGL, tactile, encodeur, bouton, potentiomètre et interrupteur pour le firmware principal |
| [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md) | Scripts d'automatisation de compilation Python pour les compilations de variantes |

Pour la carte des broches matérielles et les schémas, voir `docs/hardware/pibot-cnc-pendant-hardware-documentation.md`.  
Pour les contraintes techniques de l'application d'usine (dangerous-write, sdkconfig), voir `docs/Factory/factory_app_technical_doc.md`.


## Documents de conception (dépôt)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
- [bootloader_technical_doc](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/bootloader_technical_doc.md)
