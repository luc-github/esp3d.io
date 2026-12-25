---
title: "cnc_fluidnc"
---

# cnc_fluidnc

## Introduction

`cnc_fluidnc` est la **couche d'intégration du firmware CNC spécifique à FluidNC**. Elle implémente `ESP3DGCodeHandlerService` — le point de contact unique entre le noyau générique [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) et le protocole du firmware FluidNC.

Ses responsabilités sont :

- Classer et router les octets entrants du firmware (état, `ok`, erreur, alarme, messages, entrées de fichier, valeurs de configuration).
- Analyser les rapports d'état `<State|MPos:|WPos:|WCO:|FS:|Ov:|Pn:|Bf:|SD:…>` et transmettre les valeurs décodées à [ESP3DValues](values.md).
- Gérer une séquence de démarrage en 6 phases (intervalle d'interrogation, taille des blocs du planificateur, masque de rapport, sonde de carte SD, unité de rapport et état de l'analyseur, interrogation d'état initiale), qui ne démarre qu'une fois le contrôleur confirmé.
- Planifier les interrogations de capacité de retour à zéro par axe (`$/axes/x/homing/cycle`, `$/axes/x/homing/allow_single_axis`), une commande par tick de l'interface, afin d'éviter de saturer le transport.
- Maintenir un tampon circulaire d'historique de messages thread-safe pour les messages firmware `[MSG:ERR:]` et `[MSG:INFO:]` consommés par [firmware_status_screen](firmware_status.md).
- Fournir les paramètres de contrôle de flux (`planner_blocks_free`, `rx_bytes_free`, `max_in_flight`) consommés par [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) à chaque vérification de la porte d'émission.

**Fichiers sources :**
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.h`
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.cpp`

**Instance globale :** `esp3dGcodeHandler` (utilisée par la tâche gcode host et la couche interface).

---

## Aperçu de l'architecture

`cnc_fluidnc` se situe entre le noyau générique [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) et le firmware FluidNC, en traduisant dans les deux sens. Il est sélectionné à la **compilation** via CMake — un seul handler CNC est compilé par cible de firmware.

```mermaid
graph TD
    subgraph transport["Transports de communication"]
        SER[serial_client]
        USB[usb_serial]
        BT[bluetooth_serial]
        BLE[bluetooth_ble]
        SOCK[socket_client]
        WS[websocket_client]
    end

    subgraph gcode_host_core["gcode_host (cœur)"]
        GH[ESP3DGCodeHostService\nesp3d_gcode_host_service.cpp]
        XS[ESP3DXStream\nesp3d_x_stream.cpp]
        FLOW[cnc_gcode_host_flow\nesp3d_gcode_host_flow.cpp]
    end

    subgraph cnc_fluidnc["cnc_fluidnc (ce module)"]
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
    end

    subgraph values["Cœur - ESP3DValues"]
        EV[esp3dXValues]
    end

    subgraph ui["IU - Écrans FluidNC"]
        FSS[firmware_status_screen]
        JSC[jog_screen]
        SSC[status_screen]
        PSC[probe_screen]
        FFS[files_screen]
    end

    FluidNC["Firmware FluidNC"] -->|UART / TCP / BT / BLE| transport
    transport -->|octets bruts| GH
    GH -->|processCommand / getType / hasAck| HANDLER
    HANDLER -->|set_value| EV
    EV -->|abonnements| ui
    HANDLER -->|getStreamPlannerBlocksFree\ngetStreamRxBytesFree| FLOW
    FLOW -->|gcodeHostFlowCanSendLine| GH
    HANDLER -->|sendGcode → dispatch| GH
```

---

## Position du module dans la compilation

CMake sélectionne exactement un `esp3d_gcode_handler_service.cpp` par compilation via l'option `TARGET_FW_*`. Le contrat du handler (noms des méthodes et signatures) est le même pour toutes les cibles ; seule la logique d'analyse diffère.

| Cible CMake | Handler | Firmware |
|---|---|---|
| `TARGET_FW_FLUIDNC` | `main/target/cnc/fluidnc/` | FluidNC (ce module) |
| `TARGET_FW_GRBL` | `main/target/cnc/grbl/` | grbl |
| `TARGET_FW_GRBLHAL` | `main/target/cnc/grblhal/` | grblHAL |
| `TARGET_FW_NONE` | `main/target/none/` | Passerelle permissive |

---

## Types clés

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // auto-detect from content
    normal   =  0,  // standard G-code / $ command, appends \n, expects ok
    realtime =  1,  // single-byte realtime, no \n, no ACK expected
};
```

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1,
};
```

### `FirmwareMessage`

Stocké dans le tampon circulaire renvoyé par `getMessageHistory()`.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;
    std::string         content;
};
constexpr size_t MAX_FIRMWARE_MESSAGE_HISTORY = 30;
```

### `MCodeMask`

Masque de bits renvoyé par `parseMCodes()` pour détecter les états actifs de la broche et du refroidissement à partir de l'état de l'analyseur `[GC:]`.

```cpp
enum class MCodeMask : uint8_t {
    M3 = (1 << 0),  // Spindle CW
    M4 = (1 << 1),  // Spindle CCW
    M5 = (1 << 2),  // Spindle OFF
    M7 = (1 << 3),  // Mist coolant
    M8 = (1 << 4),  // Flood coolant
    M9 = (1 << 5),  // Coolant OFF
};
```

### Macros de commandes temps réel GRBL

Littéraux de chaîne à un caractère à utiliser avec `sendGcode(..., ESP3DCommandType::realtime)`. Définis dans l'en-tête afin que tous les modules liés à FluidNC partagent les mêmes constantes sans include séparé.

| Macro | Octet | Action |
|---|---|---|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Demande un rapport d'état |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Pause d'avance |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Reprise / démarrage du cycle |
| `GRBL_RT_SOFT_RESET` | `0x18` | Soft reset Ctrl-X |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Annulation du jog |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Bascule de la porte de sécurité |
| `GRBL_RT_FEED_100_PERCENT` | `0x90` | Correction d'avance 100 % |
| `GRBL_RT_FEED_INC_10` … `GRBL_RT_FEED_DEC_1` | `0x91`–`0x94` | Avance ±10 % / ±1 % |
| `GRBL_RT_RAPID_100_PERCENT` … `GRBL_RT_RAPID_25_PERCENT` | `0x95`–`0x97` | Rapide 100 / 50 / 25 % |
| `GRBL_RT_SPINDLE_100_PERCENT` … `GRBL_RT_SPINDLE_STOP` | `0x99`–`0x9E` | Corrections de broche |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Bascule du refroidissement abondant |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Bascule du refroidissement brume |

---

## Référence de classe — `ESP3DGCodeHandlerService`

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle() void
        +end() void
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +runMacroFile(absolute_path) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +hasMultiLineReport(data) bool
        +processCommand(data) bool
        +forwardToScreen(command) bool
        +isRealTimeCommand(cmd) bool$
        +updateReportingInterval(interval) bool
        +getInitCommand() const char*
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent() void
        +requestResetBeforeResume() void
        +requestToolChangerScan() void
        +sendHomingQueries(axis_count) bool
        +getStreamMaxInFlight() uint8_t
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +parseMCodes(gc_state) uint8_t$
        +is_mcode_set(mcodes, mask) bool$
        +extractWCS(parser_state) const char*$
        +extractValue(parser_state, prefix) const char*$
        +addMessageToHistory(type, content) void
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory() void
        +getMessageCount() size_t
        +started() bool
        -_started bool
        -_startup_commands_sent bool
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic~uint32_t~
        -_startup_reset_applied uint32_t
        -_homing_query_axes_total uint8_t
        -_homing_query_axis_idx uint8_t
        -_homing_query_step uint8_t
        -_homing_queries_sent bool
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_ignore_invalid_statement_count uint8_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
        -_reset_before_resume atomic~ResetBeforeResume~
        -_tool_changer_scan atomic~ToolChangerScan~
        -_tool_changer_found bool
        -scanToolChangerLine(data) bool
        -resetToolChangerScan() void
        -tickHomingQueries() void
        -applyStartupReset() void
        -isStatus(data) bool
        -processStatus(data) bool
        -extract_value_between(src, start, end, out, max) bool
    }
```

---

## Cycle de vie

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant H as esp3dGcodeHandler
    participant GH as gcodeHostService
    participant FW as FluidNC

    App->>H: begin()
    Note over H: Lit esp3d_polling_interval dans la NVS\n_started = true

    loop À chaque tick de la tâche gcode_host (~10 ms)
        GH->>H: handle()
        H->>H: sendStartupCommands() [phases 0-5]
        H->>H: tickHomingQueries() [une commande/tick]
    end

    FW-->>GH: octets bruts
    GH->>H: getType(data)
    GH->>H: processCommand(data)
    H->>H: set_value() sur ESP3DValues

    App->>H: end()
    Note over H: _started = false\nEfface l'historique des messages
```

---

## Séquence de démarrage

`sendStartupCommands()` progresse à travers 6 phases, une par appel depuis `handle()`. Chaque phase envoie exactement une commande et revient immédiatement — elle ne bloque pas.

```mermaid
flowchart TD
    START(["begin() appelé\n_started = true"])
    WAIT{"server_status == C?\n(rapport d'état, bannière ou réponse $I)"}
    P0["Phase 0\n$Report/Interval=N\n(ignorée si l'interrogation est désactivée)"]
    P1["Phase 1\n$planner_blocks"]
    P2["Phase 2\n$10=2\n(WPos + masque de rapport de tampon)"]
    P3["Phase 3\n$SDCARD\n(détection de la carte SD)"]
    P4["Phase 4\n$report_inches + $G\n(unité de rapport, état du parseur - G20/G21, WCS)"]
    P5["Phase 5\n? (état en temps réel)\n_startup_commands_sent = true"]
    DONE(["Démarrage terminé\nJalon de heap journalisé"])

    START --> WAIT -->|oui| P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> DONE
    WAIT -->|non| START
```

**Attente du contrôleur (a14) :** `handle()` applique d'abord une réinitialisation de session du contrôleur en attente (`gcodeHostService.consumeControllerSessionReset()`), **avant** qu'aucune commande de démarrage du tick ne soit mise en file, afin que la purge ne puisse jamais perdre la séquence de démarrage rejouée. La séquence ne démarre ensuite qu'une fois `server_status` égal à `C` (un rapport d'état, la bannière de bienvenue ou la réponse `$I` a confirmé le contrôleur), comme décrit dans [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md). Rien n'est envoyé à l'aveugle vers une ligne silencieuse, où les commandes attendraient indéfiniment leur `ok`.

**`$10=2` (a14, était `$10=3`) :** WPos et l'état du tampon (`|Bf:` est nécessaire au contrôle de flux). Le rapport arrondit chaque valeur à 3 décimales, donc une position calculée à partir de deux valeurs arrondies (MPos − WCO) peut être fausse de 0,001 (par exemple après `G92 X0` sur une position à demi-micron). La position de travail est celle qui est remise à zéro et avec laquelle on travaille, c'est donc celle qui est rapportée exactement ; MPos est calculée (WPos + WCO) et peut afficher l'écart de ±0,001 à la place.

**`$report_inches` (a14) :** interroge l'unité des positions dans les rapports d'état (`$/report_inches=true|false`, stockée dans `report_unit`), qui est indépendante de l'unité de travail G20/G21. Voir [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

**Bannière de bienvenue = nouvelle session (a14) :** la bannière `Grbl …[FluidNC` signifie que FluidNC a redémarré sa session (soft reset ou redémarrage) : les réglages de session tels que `$Report/Interval` sont perdus. Le handler appelle `gcodeHostService.requestControllerSessionReset()` (le contrôleur a jeté son tampon, donc l'hôte abandonne son état en vol et toute tâche en cours ; appliqué sur la tâche de l'hôte, purge d'abord), puis `resetStartupCommandsSent()` pour rejouer la séquence de démarrage et les interrogations de retour à zéro, et `resetToolChangerScan()`. Voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets ».

**Réinitialisation de la poignée de main (§2.14) :** toute tâche (RX du transport, reconnexion LVGL) appelle `resetStartupCommandsSent()`, qui incrémente de façon atomique `_startup_reset_generation`. La tâche hôte consomme le compteur dans `sendStartupCommands()` entre deux phases, de sorte que la machine à phases n'observe jamais un état de réinitialisation partielle. La réinitialisation réelle est appliquée par `applyStartupReset()` uniquement sur la tâche hôte.

---

## Requêtes de homing

Une fois la séquence de démarrage terminée (sa dernière phase envoie `?`, ce qui fait planifier ces requêtes par le rapport d'état qui suit) et le nombre d'axes connu, `sendHomingQueries()` planifie des requêtes de capacité de homing par axe. `tickHomingQueries()` les vide **une commande par tick de `handle()`** afin d'éviter de saturer le transport.

```mermaid
flowchart TD
    SR["processStatus() détecte axis_count > 0"]
    SHQ["sendHomingQueries(axis_count)\narme la fenêtre d'ignorance : _ignore_invalid_statement_count = axis_count * 2\n_homing_query_axes_total = axis_count"]
    TICK["tickHomingQueries() - appelé à chaque tick de handle()"]
    STEP0["étape 0 : $/axes/x/homing/cycle"]
    STEP1["étape 1 : $/axes/x/homing/allow_single_axis\nfait avancer l'index d'axe"]
    DONE["Tous les axes terminés\n_homing_queries_sent = true\nJalon de tas mémoire journalisé"]

    SR --> SHQ
    SHQ --> TICK
    TICK --> STEP0 --> STEP1 --> TICK
    STEP1 -->|dernier axe| DONE
```

Les versions de FluidNC qui ne disposent pas de réglages de homing par axe répondent avec `error:3` / `[MSG:ERR: Invalid $ statement]`. La fenêtre `_ignore_invalid_statement_count` absorbe exactement `axis_count * 2` de ces réponses (une par commande, deux commandes par axe) sans les transmettre à l'interface web comme de véritables erreurs.

Les lignes `[MSG:ERR: ...]` envoyées par FluidNC lorsqu'aucune carte SD n'est insérée sont toujours ignorées (recherche de sous-chaîne, donc tout code d'erreur est couvert) : `sdmmc_card_init failed code 0x...`, `Failed to mount device`, `filesystem error: SD Card is inaccessible: ESP_...`. Ce ne sont pas des erreurs du firmware, elles ne définissent donc ni `firmware_status` à `ERROR:...` / `last_error_status`, ni n'ajoutent d'entrée à l'historique des messages. La liste est `sd_absent_errors[]` dans la branche `[MSG:ERR:` du gestionnaire FluidNC.

---

## Classification des données entrantes — `getType()`

`getType()` est appelé par l'hôte gcode sur chaque ligne reçue **avant** `processCommand()`. Il renvoie une valeur `ESP3DDataType` qui régit la libération de crédit du contrôle de flux (ack → libération d'un emplacement en vol) et l'acheminement.

| Motif de réponse | `ESP3DDataType` renvoyé |
|---|---|
| `<…>` (rapport d'état) | `response` |
| `ok` (ancré) | `ack` |
| `error:N` | `error` |
| `ALARM:N` | `error` |
| `[MSG:…]`, `[GC:…]`, `[PRB:…]`, `[VER:…]`, `Grbl …` | `response` |
| `/SDCARD:…` | `response` |
| `[DIR:…]`, `[FILE:…]`, `[/sd/…]` ou `[/sd …]` | `response` |
| `G…`, `M…`, `T…` (avec un code numérique) | `gcode` |
| `$…` | `esp_command` |
| `?`, `!`, `~`, `\x18` (caractère unique) | `gcode` |
| `[ESPxxx]` | `esp_command` |
| `!` (gcode d'urgence) | `emergency_command` |
| `[ESP701]` | `emergency_command` |
| `;`, `#`, `(` | `comment` |
| ligne vide | `empty_line` |
| sinon | `unknown` |

> **Ancrage de l'ack :** seule une ligne dont les deux premiers octets sont `ok` suivis d'un espace, d'un saut de ligne ou de `\0` libère un crédit de contrôle de flux. Une correspondance de sous-chaîne (par ex. un nom de fichier contenant « ok ») ne doit pas libérer de crédit.

---

## Traitement des données entrantes — `processCommand()`

`processCommand()` est appelé pour chaque ligne qui n'a pas été classée comme un ack. Il renvoie `true` si la ligne a été reconnue et consommée.

```mermaid
flowchart TD
    DATA["ligne de données reçue"]
    OK{"commence par 'ok' ?"}
    STATUS{"isStatus() = '<...>' ?"}
    GRBL{"commence par 'Grbl ...[FluidNC' ?"}
    ERROR{"commence par 'error:' ?"}
    ALARM{"commence par 'ALARM:' ?"}
    CFG{"commence par '$' et contient '=' ?"}
    GC{"commence par '[GC:' ?"}
    HOMED{"commence par '[MSG:Homed' ?"}
    MSGERR{"commence par '[MSG:ERR:' ?"}
    MSGMACHINE{"commence par '[MSG:Machine:' ?"}
    MSGINFO{"commence par '[MSG:INFO:' ?"}
    DIR{"commence par '[DIR:', '[/sd/' ou '[/sd ' ?"}
    FILE{"commence par '[FILE:' ?"}
    PRB{"commence par '[PRB:' ?"}
    VER{"commence par '[VER:' ?"}
    SDCARD{"commence par '/SDCARD:' ?"}
    SCREEN["forwardToScreen() - M117"]
    UNKNOWN["retourne false"]

    CD{"analyse $CD en cours ?\nscanToolChangerLine()"}
    DATA --> CD -->|déverse la ligne| DONE0["retourne true"]
    CD -->|non| OK
    OK -->|oui| DONE1["retourne true"]
    OK -->|non| STATUS
    STATUS -->|oui| PROC_STATUS["processStatus()\nmet à jour 20+ ESP3DValues"]
    STATUS -->|non| GRBL
    GRBL -->|oui| CONN["définit connection_status='C'\ndéfinit server_status='C'\nrequestControllerSessionReset()\nresetStartupCommandsSent()\nresetToolChangerScan()"]
    GRBL -->|non| ERROR
    ERROR -->|oui| ERR_PROC["décode le code d'erreur\ndéfinit firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    ERROR -->|non| ALARM
    ALARM -->|oui| ALM_PROC["décode le code d'alarme\ndéfinit firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    ALARM -->|non| CFG
    CFG -->|oui| CFG_PROC["analyse planner_blocks\nhoming/cycle, allow_single_axis\nreport_inches -> report_unit"]
    CFG -->|non| GC
    GC -->|oui| GC_PROC["définit parser_state\nextrait G20/G21 -> current_unit"]
    GC -->|non| HOMED
    HOMED -->|oui| HOMED_PROC["envoie '?' en temps réel"]
    HOMED -->|non| MSGERR
    MSGERR -->|oui| MSGERR_PROC["vérifie la fenêtre d'ignorance\ndéfinit firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    MSGERR -->|non| MSGMACHINE
    MSGMACHINE -->|oui| MACH_PROC["définit board_name"]
    MSGMACHINE -->|non| MSGINFO
    MSGINFO -->|oui| INFO_PROC["extrait le nom Machine s'il est présent\ndéfinit board_name\naddMessageToHistory(INFO)"]
    MSGINFO -->|non| DIR
    DIR -->|oui| DIR_PROC["set_value_wait(firmware_file_entry)"]
    DIR -->|non| FILE
    FILE -->|oui| FILE_PROC["filtre par extensions autorisées\ndéfinit firmware_file_entry si accepté"]
    FILE -->|non| PRB
    PRB -->|oui| PRB_PROC["définit probe_status"]
    PRB -->|non| VER
    VER -->|oui| VER_PROC["extrait 'FluidNC vX.Y.Z'\ndéfinit fw_version, target_fw_info\nresetToolChangerScan()\nserver_status='C' (+ connection_status sur le port série)"]
    VER -->|non| SDCARD
    SDCARD -->|oui| SD_PROC["définit fw_has_sd='1'"]
    SDCARD -->|non| SCREEN
    SCREEN -->|correspond| SCR_PROC["définit status_bar_label (M117)"]
    SCREEN -->|aucune correspondance| UNKNOWN
```

---

## Analyse du rapport d'état — `processStatus()`

Le format du rapport d'état de FluidNC est `<State|field:value|…>`. `processStatus()` le décompose et pousse chaque champ décodé dans `ESP3DValues`.

```mermaid
flowchart TD
    RAW["raw: <State|MPos:x,y,z|WCO:x,y,z|FS:f,s|Ov:f,r,s|Pn:XY|Bf:b,r|SD:p,file>"]
    S1["1. State -> firmware_status\nconnection_status / server_status -> 'C'"]
    S2["2. MPos: -> position_mx/my/mz/ma/mb/mc"]
    S3["3. WPos: -> position_wx/wy/wz/wa/wb/wc"]
    S4["4. WCO: -> wco_x/y/z/a/b/c (persistant)"]
    S5["5. Calcul des positions manquantes\nWPos = MPos - WCO  /  MPos = WPos + WCO"]
    S6["6. FS: -> feed_rate, spindle_speed\n(ou F: et S: séparément)"]
    S7["7. Ov: -> feed_override, rapid_override, spindle_override"]
    S8["8. Pn: -> pin_states"]
    S9["9. A: -> accessory_states"]
    S10["10. Bf: -> buffer_blocks, buffer_bytes\n_stream_planner_blocks, _stream_rx_bytes mis à jour"]
    S11["11. SD: -> job_progress, job_filename, job_status"]
    S12["12. Ln: -> job_current_line"]
    S13["13. axis_count -> sendHomingQueries() (une seule fois)"]

    RAW --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7 --> S8 --> S9 --> S10 --> S11 --> S12 --> S13
```

**Précision des positions (a14) :** les positions conservent la précision du rapport du firmware : 3 décimales en mm, 4 en pouce (`report_unit` = `1`). Idem pour le WCO, puisque WPos est calculé à partir de celui-ci et qu'un WCO arrondi décalerait WPos.

**Broches (a14) :** `|Pn:` n'est signalé que tant qu'une broche est active. En l'absence du champ, `pin_states` est vidé une seule fois (pas à chaque rapport), ce qui permet à l'interface web de supprimer les broches périmées.

**Suivi de la réinitialisation avant reprise :** voir [Réinitialisation avant reprise](#réinitialisation-avant-reprise-a14) ci-dessous.

**Persistance du WCO :** FluidNC n'inclut `WCO:` que dans un rapport d'état sur N (le masque de rapport est défini par `$10=2`). Lorsqu'il est absent, `processStatus()` recharge les dernières valeurs de WCO stockées dans `ESP3DValues` et s'en sert pour déduire le type de position manquant. Cela signifie que l'interface web dispose toujours à la fois de MPos et de WPos, même si un seul est présent dans le message brut.

---

## `sendGcode()` — Dispatch unifié des commandes

Toutes les commandes sortantes (temps réel comme normales) passent par `sendGcode()`. La méthode alloue un seul `ESP3DMessage`, définit sa priorité, ajoute un saut de ligne pour les commandes normales (à l'aide d'un tampon de pile fixe de 256 octets — aucune allocation sur le tas), puis transmet à `esp3dCommands.dispatch()`.

```mermaid
flowchart TD
    SG["sendGcode(data, origin, requestId, cmdType, priority)"]
    CHK_DATA{"data non vide ?"}
    CHK_CLIENT{"canSendData()?"}
    NEW_MSG["ESP3DClient::newMsg(origin -> stream, admin)"]
    SET_PRI["newMsgPtr->priority = priority"]
    NEWLINE{"cmd normal\nretour à la ligne manquant ?"}
    COPY_NL["copie vers le tampon de pile de 256 octets\najout du retour à la ligne"]
    COPY_DIRECT["setDataContent direct"]
    DISPATCH["esp3dCommands.dispatch(msg)"]

    SG --> CHK_DATA -->|oui| CHK_CLIENT
    CHK_DATA -->|non| ERR["return false"]
    CHK_CLIENT -->|oui| NEW_MSG --> SET_PRI --> NEWLINE
    CHK_CLIENT -->|non| ERR
    NEWLINE -->|oui| COPY_NL --> DISPATCH
    NEWLINE -->|non| COPY_DIRECT --> DISPATCH
```

`sendGcode()` définit aussi `msg->realtime` à partir du type de commande qu'il connaît, afin que l'hôte gcode n'ait pas à le recalculer. Le `?` en temps réel est un octet unique sans saut de ligne : FluidNC n'envoie aucun `ok` pour celui-ci et répond immédiatement, même en Hold (l'ancienne note selon laquelle les `ok` s'accumulaient pendant un hold ne s'applique plus).

**Priorité par rapport au type de commande :**

| `cmdType` | `priority` | Cas d'usage |
|---|---|---|
| `realtime` | `normal` | `?` d'interrogation d'état — respecte l'ordre de la file |
| `realtime` | `high` | `!` feed hold, `\x85` annulation du jog — contourne la file de l'hôte |
| `normal` | `normal` | Commandes G-code et `$` standard (par défaut) |
| `normal` | `high` | Usage futur (contourne l'hôte, formatage normal) |

---

## Réinitialisation avant reprise (a14)

Une séquence annulée maintenue avec `!` (par exemple STOP pendant un sondage ou un changement d'outil) ne doit jamais redémarrer sur `~`. L'écran appelle `requestResetBeforeResume()` (tâche LVGL), qui arme un état atomique :

| État | Défini par | Signification |
|---|---|---|
| `none` | par défaut ; une réinitialisation logicielle envoyée ; le contrôleur a quitté Hold d'une autre manière | Rien en attente |
| `armed` | `requestResetBeforeResume()` | En attente du statut HOLD (RUN est accepté : décélération juste après `!`) |
| `hold_seen` | `processStatus()` (tâche RX) | Le contrôleur est en hold |

Tant que l'état n'est pas `none`, un cycle start `~` envoyé via `sendGcode()` est remplacé par `gcodeHostService.resetAll()` et une réinitialisation logicielle `0x18` (le contrôleur jette son tampon, donc la ligne en vol ne serait jamais acquittée). Toute réinitialisation logicielle réellement envoyée efface l'état ; en cas d'échec d'envoi, l'état reste armé. Tout statut autre que HOLD (ou RUN avant le hold) l'efface, de sorte qu'un drapeau périmé ne puisse jamais transformer une reprise ultérieure en réinitialisation. Appelants : les écrans de sondage et de changement d'outil de chaque firmware CNC.

## Analyse du changeur d'outils — `$CD` (a14)

`requestToolChangerScan()` (tâche LVGL) envoie `$CD` une fois par session du contrôleur pour savoir si une broche possède un changeur d'outils. Le résultat se trouve dans la valeur `fw_tool_changer` :

| Valeur | Signification |
|---|---|
| `?` | Inconnu (aucune analyse encore effectuée, analyse interrompue, nouvelle session) |
| `s` | Analyse en attente (l'écran de changement d'outil garde M6T désactivé jusqu'à la réponse ; un dump prend quelques secondes) |
| `0` | Pas de changeur d'outils |
| `1` | Une broche a un `atc:` ou un `m6_macro:` non vide |

L'état du balayage (`idle` → `sent` → `dump_seen` → `idle`) est atomique et écrit depuis les deux tâches. Pendant son exécution, `scanToolChangerLine()` voit chaque ligne en premier : les lignes du dump de configuration (`key:` / `key: value`, de premier niveau ou indentées) sont consommées ; le `ok` de clôture ne termine le balayage qu'une fois le dump commencé (un `ok` antérieur appartient à une commande plus ancienne) ; `error:` ou 10 s sans fin (`TOOL_CHANGER_SCAN_TIMEOUT_MS`) donne `?`, et l'écran revient alors à la détection du changeur d'outils manquant après M6T. `resetToolChangerScan()` (bannière, réponse `$I`) remet `?`, car la configuration a pu changer. Flux UX : [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Interface de contrôle de flux

Le module [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) appelle les méthodes suivantes à chaque vérification de la porte d'émission (TX). Elles doivent retourner des entiers mis en cache — aucune analyse de chaîne n'est autorisée sur le chemin critique.

| Méthode | Retourne | Mise à jour par |
|---|---|---|
| `getStreamMaxInFlight()` | `4` (constante de compilation) | — |
| `getStreamPlannerBlocksFree()` | `_stream_planner_blocks` (uint8_t) | `processStatus()` via le champ `|Bf:|` |
| `getStreamRxBytesFree()` | `_stream_rx_bytes` (uint16_t) | `processStatus()` via le champ `|Bf:|` |
| `getStreamRxBufferSize()` | `256` (longueur maximale de ligne FluidNC) | — |

`|Bf:b,r|` est borné avant la réduction de type : une valeur malformée > 255 ou > 65535 est bornée au maximum du type plutôt que de déborder.

---

## Historique des messages

Le tampon circulaire accumule les lignes `[MSG:ERR:]` et `[MSG:INFO:]` reçues du firmware. Il est consommé par [firmware_status_screen](firmware_status.md) via `getMessageHistory()`.

```mermaid
sequenceDiagram
    participant RX as Tâche hôte Gcode (voie RX)
    participant H as esp3dGcodeHandler
    participant EV as ESP3DValues
    participant UI as firmware_status_screen (tâche LVGL)

    RX->>H: processCommand("[MSG:ERR:Échec d'hométage]")
    H->>H: addMessageToHistory(ERR, "Échec d'hométage")\n_message_history.push_back()\ntampon circulaire : pop_front si > 30
    H->>EV: set_value(message_history, "Échec d'hométage")
    EV->>UI: rappel d'abonnement (tâche LVGL)
    UI->>H: getMessageHistory() - renvoie une copie instantanée sous mutex
    UI->>UI: nouveau rendu de la liste des messages
```

**Sécurité des threads :** `_message_history` est protégé par `_message_history_mutex`. `addMessageToHistory()` verrouille le mutex pour la mutation du deque, puis le libère avant d'appeler `set_value()` (qui acquiert le mutex d'`ESP3DValues`) afin d'éviter les interblocages liés à l'ordre de verrouillage. `getMessageHistory()` retourne un `std::vector` instantané — les appelants n'itérent jamais le deque vivant.

**Mémoire insuffisante (a14) :** la construction de la chaîne de message et son insertion dans le deque sont encapsulées dans `try` / `catch (std::bad_alloc)`. En cas d'OOM dans la tâche RX, le message est abandonné et l'historique précédent conservé, avec un journal d'erreur indiquant le tas libre et le plus grand bloc libre, au lieu d'un `abort()` qui réinitialiserait la carte.

---

## Tables des codes d'erreur et d'alarme

FluidNC signale les erreurs sous la forme `error:N` et les alarmes sous la forme `ALARM:N`. `processCommand()` convertit les codes numériques en textes courts en anglais via `fluidnc_error_text()` et `fluidnc_alarm_text()` (fonctions statiques de portée fichier, non exportées).

**Codes d'erreur (sélection) :**

| Code | Texte |
|---|---|
| 1 | Lettre de commande attendue |
| 8 | La commande exige un état inactif |
| 9 | G-code lock |
| 60 | Échec du montage du périphérique |
| 110 | Échec de l'authentification |
| 130 | Déplacement manuel annulé |
| 152 | La configuration est invalide |

**Codes d'alarme :**

| Code | Texte |
|---|---|
| 1 | Limite matérielle déclenchée |
| 3 | Réinitialisation en cours de mouvement |
| 4 | Échec de la sonde (état initial) |
| 6 | Échec du retour à zéro (réinitialisation) |
| 9 | Échec du retour à zéro (aucune fin de course) |
| 14 | Unhomed |

Les tables complètes se trouvent dans le fichier `.cpp`. Les codes non reconnus retombent sur `"Unknown error"` / `"Unknown alarm"`.

---

## Utilitaires d'état du parseur (statiques)

Ces utilitaires analysent la chaîne d'état modal `[GC:]` reçue après `$G`. Ce sont des méthodes statiques utilisables depuis n'importe quel écran d'interface FluidNC sans nécessiter d'instance de handler.

### `parseMCodes(gc_state)`

Retourne un masque de bits `uint8_t` des codes M actifs. À utiliser avec `is_mcode_set()`.

```cpp
const char* ps = esp3dXValues.get_value(ESP3DValuesIndex::parser_state);
uint8_t m = ESP3DGCodeHandlerService::parseMCodes(ps);
bool spindle_on = ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M3)
               || ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M4);
```

### `extractWCS(parser_state)`

Retourne un pointeur vers un tampon statique de 4 octets (`"G54"` … `"G59"`, `"G28"`, `"G30"`, `"G92"`). Valeur par défaut `"G54"` s'il n'en est trouvé aucun. Le dernier G-code correspondant l'emporte (ce qui couvre les cas où l'état du parseur liste plusieurs codes WCS).

### `extractValue(parser_state, prefix)`

Retourne un pointeur vers un tampon statique de 12 octets contenant la valeur numérique suivant le caractère de préfixe donné (`'F'` pour la vitesse d'avance, `'S'` pour la vitesse de broche, `'T'` pour le numéro d'outil). Retourne `"0"` s'il n'est pas trouvé.

> **Avertissement tampon statique :** les trois utilitaires écrivent dans un seul tampon `static char`. Ils ne sont pas réentrants et ne doivent être appelés que depuis la tâche LVGL (cœur 1).

---

## `runMacroFile()`

FluidNC possède une carte SD intégrée au firmware. Les macros qui s'y trouvent sont exécutées en envoyant `$SD/Run=<absolute_path>`. Cela contraste avec grbl (pas de SD firmware — les macros sont transmises depuis la SD du boîtier de commande via l'hôte gcode) et grblHAL (modèle de SD firmware similaire).

```cpp
bool ESP3DGCodeHandlerService::runMacroFile(const std::string& absolute_macro_path) {
    std::string command = "$SD/Run=" + absolute_macro_path;
    return sendGcode(command.c_str(), ESP3DClientType::system, {.id = 0},
                     ESP3DCommandType::normal);
}
```

Appelé par [fluidnc_module_files](fluidnc_module_files.md) lorsque l'utilisateur confirme le lancement d'un travail depuis l'écran des fichiers.

---

## Réglages de la cible (a14)

`main/target/cnc/fluidnc/esp3d_target_settings_defs.inc` a reçu ces réglages NVS (section INI `[pendant]`) :

| Réglage | Clé NVS | Défaut | Rôle |
|---|---|---|---|
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | `0` | La liste des réglages affiche les réglages de jog des 6 axes (`1`) ou seulement ceux des axes détectés (`0` ; 3 tant qu'ils ne sont pas encore connectés) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | `0` | `1` : les pas de jog / les vitesses d'avance et leurs libellés suivent l'unité de rapport (`$13` / `report_inches`) au lieu de G20/G21, et chaque `$J` porte ce mot d'unité (`$J=G21G91…` / `$J=G20G91…`). La sonde suit la même unité (libellé "Commands in position unit") ; son mot d'unité est modal, de sorte que l'unité de travail et le mode de distance sont restaurés après une sonde réussie. `0` : mode classique, aucun mot d'unité sur les axes linéaires. Les axes rotatifs reçoivent toujours `G21` |
| `esp3d_x/y/z_probe_params` | `tgt_prb_x/y/z` | `mm;0;30;5;300;in;0;1.2;0.2;12` (Z : `mm;10;-50;3;200;in;0.4;-2;0.12;8`) | Sonde par axe `offset;max_travel;retract;feed_rate`, une section par unité de travail, modifiable uniquement depuis l'écran de sonde |
| `esp3d_a/b/c_probe_params` | `tgt_prb_a/b/c` | `0;360;10;100` | Axes rotatifs : degrés, aucune section d'unité |
| `esp3d_jog_wheel_sensitivity` | `jog_wheel_sens` | `0` | Uniquement avec `ESP3D_HARDWARE_ENCODER_FEATURE`. `0` = jog à la molette classique ; `1`–`100` = l'avance suit la vitesse de la molette, le pas suivant étant déclenché au-delà d'un seuil de vitesse (voir [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)) |

Les listes de pas de jog et de vitesses d'avance ont désormais une section par unité de travail, par exemple `mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4` et `mm;100;500;1000;2000;5000;in;4;20;40;80;200` (voir [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)). Logique d'unités complète : [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

---

## `ESP3DValues` écrits par ce module

`processStatus()` et `processCommand()` écrivent ensemble les valeurs suivantes. Tous les écrans d'interface en aval s'y abonnent via `esp3dXValues.subscribe()`.

| `ESP3DValuesIndex` | Écrit quand | Champ source |
|---|---|---|
| `firmware_status` | À chaque rapport d'état | `<State>` |
| `connection_status` | Sur la bannière `<…>`, `Grbl …[FluidNC`, ou la réponse `$I` sur un lien série / UART Ext | — |
| `server_status` | Sur la bannière `<…>`, `Grbl …[FluidNC`, ou la réponse `$I` | — |
| `report_unit` | Réponse `$/report_inches=` | `0` mm, `1` pouce |
| `fw_tool_changer` | Balayage `$CD` | `?`, `s`, `0`, `1` |
| `position_mx/my/mz/ma/mb/mc` | Rapport d'état | `MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | Rapport d'état | `WPos:` ou calculée |
| `wco_x/y/z/a/b/c` | Rapport d'état (lorsque `WCO:` est présent) | `WCO:` |
| `axis_count` | Premier rapport d'état avec des positions | dérivé |
| `feed_rate` | Rapport d'état | `FS:` ou `F:` |
| `spindle_speed` | Rapport d'état | `FS:` ou `S:` |
| `feed_override` | Rapport d'état | champ `Ov:` 0 |
| `rapid_override` | Rapport d'état | champ `Ov:` 1 |
| `spindle_override` | Rapport d'état | champ `Ov:` 2 |
| `pin_states` | Rapport d'état | `Pn:` |
| `accessory_states` | Rapport d'état | `A:` |
| `buffer_blocks` | Rapport d'état | champ `Bf:` 0 |
| `buffer_bytes` | Rapport d'état | champ `Bf:` 1 |
| `job_progress` | Rapport d'état | `SD:` pourcentage |
| `job_filename` | Rapport d'état | `SD:` nom de fichier (retire le préfixe `/sd/`) |
| `job_status` | Rapport d'état | dérivé de la progression SD |
| `job_current_line` | Rapport d'état | `Ln:` |
| `parser_state` | Réponse `[GC:]` | chaîne complète nettoyée |
| `current_unit` | Réponse `[GC:]` | G20=pouce(`"1"`), G21=mm(`"0"`) |
| `probe_status` | Réponse `[PRB:]` | `x,y,z:success` |
| `fw_version` | Réponse `[VER:]` | `FluidNC vX.Y.Z` |
| `target_fw_info` | Réponse `[VER:]` | identique à `fw_version` |
| `fw_has_sd` | Réponse `/SDCARD:` | `"1"` |
| `board_name` | `[MSG:Machine:]` / `[MSG:INFO:Machine …]` | chaîne du nom de la machine |
| `last_error_status` | `error:N` / `ALARM:N` / `[MSG:ERR:]` | texte d'erreur |
| `firmware_file_entry` | `[DIR:]`, `[FILE:]`, `[/sd/]` / `[/sd ]` (marqueur de fin : les anciennes versions de FluidNC envoient `[/sd/ Free:…]`, les versions récentes `[/sd Free:…]`) | ligne firmware brute, avec `set_value_wait()` |
| `planner_blocks` | Réponse `$/planner_blocks=N` | chaîne de valeur |
| `homing_cycle_x/y/z/a/b/c` | Réponse `$/axes/x/homing/cycle` | `"0"` / `"1"` |
| `homing_single_x/y/z/a/b/c` | `$/axes/x/homing/allow_single_axis` | `"0"` / `"1"` |
| `message_history` | `[MSG:ERR:]` / `[MSG:INFO:]` | déclencheur de notification uniquement |
| `status_bar_label` | Commande `M117` | texte du message |

---

## Modules équivalents

L'interface du handler est identique pour les trois cibles CNC. Les différences propres au firmware sont isolées dans chaque `esp3d_gcode_handler_service.cpp`.

| Module | Répertoire | Firmware | Modèle SD |
|---|---|---|---|
| `cnc_fluidnc` *(ce module)* | `main/target/cnc/fluidnc/` | FluidNC | SD firmware — `$SD/Run=` |
| `cnc_grbl` | `main/target/cnc/grbl/` | grbl | Pas de SD firmware — flux depuis le boîtier de commande |
| `cnc_grblhal` | `main/target/cnc/grblhal/` | grblHAL | SD firmware — commande d'exécution du firmware |

---

## Dépendances

| Dépendance | Rôle |
|---|---|
| [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Appelle `getType()`, `processCommand()`, `hasAck()`, `sendStartupCommands()`, les getters de contrôle de flux |
| [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Lit `_stream_planner_blocks` / `_stream_rx_bytes` pour la porte d'émission TX |
| [ESP3DValues](values.md) | Système de valeurs observables — reçoit tout l'état firmware analysé |
| [ESP3DCommands](esp3d_core.md) | Garde `canSendData()` ; `dispatch()` pour les messages sortants |
| [ESP3DSettings](esp3d_core.md) | Lit `esp3d_polling_interval` et `esp3d_files_extensions` depuis NVS |
| [fluidnc_module_files](fluidnc_module_files.md) | Appelle `runMacroFile()` pour le lancement d'un travail SD |
| [firmware_status_screen](firmware_status.md) | Consomme `getMessageHistory()` |
| [fluidnc_module screens](fluidnc_module.md) | S'abonnent aux valeurs écrites par ce module |

---

## Contraintes clés

- **Tâche hôte uniquement pour les mutations.** `_startup_commands_phase`, `_homing_query_*` et `applyStartupReset()` sont écrits exclusivement sur la tâche hôte gcode. `resetStartupCommandsSent()` est la seule méthode sûre à appeler depuis d'autres tâches (elle se contente d'incrémenter un `std::atomic`).
- **Aucun blocage dans `handle()`.** `sendStartupCommands()` et `tickHomingQueries()` envoient une commande par appel et retournent immédiatement — elles ne tournent jamais en boucle et n'attendent jamais de réponse.
- **Aucune allocation sur le tas dans le chemin critique de `sendGcode()`.** Le tampon d'ajout du saut de ligne est un tableau de 256 octets sur la pile. Les commandes de plus de 254 octets sont rejetées avec un journal d'erreur.
- **`_stream_planner_blocks` / `_stream_rx_bytes` sont de simples caches.** Ils sont mis à jour depuis `|Bf:|` dans `processStatus()` et lus depuis `gcodeHostFlowCanSendLine()` sans analyse de chaîne.
- **Le mutex de l'historique des messages ne doit pas être détenu lors de l'appel à `set_value()`.** `addMessageToHistory()` libère toujours `_message_history_mutex` avant de notifier `ESP3DValues`, afin d'éviter un interblocage lié à l'ordre de verrouillage avec le mutex interne de `ESP3DValues`.
- **Les tampons d'analyse statiques ne sont pas réentrants.** `extractWCS()`, `extractValue()` et `parseMCodes()` écrivent dans des tampons `static char`. Ils ne doivent être appelés que depuis la tâche LVGL (Core 1) ou un contexte mono-thread.


## Documents de conception (dépôt)

- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
