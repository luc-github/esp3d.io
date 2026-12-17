---
title: "Intégration du firmware CNC"
---

# Intégration du firmware CNC

## Objectif

Le module `CNC_Firmware_Integration` est le **pont bidirectionnel entre le firmware du boîtier de commande et la commande CNC connectée**. Il est chargé de :

- Planifier, cadencer et accuser réception de chaque commande G-code ou ESP sortante, au moyen d'une file de priorité et d'un moteur de streaming FreeRTOS (`ESP3DGCodeHostService`).
- Analyser les réponses du protocole du firmware (rapports d'état, accusés `ok`/`error`, listes de fichiers, état du parseur) et publier les valeurs décodées dans le magasin observable `ESP3DValues`, afin que l'interface web réagisse en temps réel.
- Appliquer les portes de contrôle de flux avant chaque ligne transmise, pour éviter de saturer le tampon RX et la file du planificateur de la commande.
- Gérer le cycle de vie de la session propre à chaque famille de firmware (séquences de démarrage, négociation du jeton MPG, interrogation de l'état).

Le module est **compilé une seule fois par cible de firmware**. CMake sélectionne exactement un gestionnaire de firmware et une implémentation du contrôle de flux au moment de la compilation — il n'y a aucune surcharge liée au polymorphisme à l'exécution.

Le même noyau (`ESP3DGCodeHostService`, `ESP3DXStream`) sert aussi le **domaine de l'imprimante 3D** : un gestionnaire Marlin et une couche de flux pour imprimante 3D existent à titre de base (`main/target/3dprinter/`). Repetier et Smoothieware ne sont que des espaces réservés (`description.txt`, aucun code).

---

## Aperçu de l'architecture

### Position du module dans la pile firmware

```mermaid
graph TD
    subgraph Producers["Producteurs de commandes"]
        UI["Écrans de l'interface\njog / statut / macros / sonde"]
        CMD["ESP3DCommands\nESP700 / ESP701"]
        HTTP["HTTP / WebSocket\nGestionnaires"]
        MACRO["Gestionnaire de macros\nScripts SD / Flash"]
    end

    subgraph CNC_Firmware_Integration["Intégration au firmware CNC"]
        XS["ESP3DXStream\nOrchestrateur de transport"]
        GHS["ESP3DGCodeHostService\nOrdonnanceur · Machine à états · E/S fichiers"]
        FLOW["gcodeHostFlow*\nPortes de contrôle de flux"]
        HANDLER["ESP3DGCodeHandlerService\nGestionnaire de protocole firmware"]
    end

    subgraph Transports["Transports de sortie - un seul actif"]
        SER["Série UART"]
        USB["Série USB"]
        BT["BT SPP / BLE"]
        SOCK["Socket / WebSocket"]
    end

    subgraph Values["Cœur - ESP3DValues"]
        EV["esp3dXValues\nMagasin d'état observable"]
    end

    UI & CMD & HTTP & MACRO -->|traite msg| GHS
    XS --> GHS
    XS --> Transports
    GHS <-->|gcodeHostFlow*| FLOW
    GHS <-->|classifie RX / envoie| HANDLER
    HANDLER -->|set_value| EV
    EV -->|abonnements| UI
    GHS -->|distribution| Transports
    Transports <-->|octets| CNC["Firmware CNC\nFluidNC / grblHAL / GRBL"]
```

### Sélection des couches à la compilation

```mermaid
graph LR
    subgraph Core["Noyau - partagé entre toutes les cibles"]
        GHS2["ESP3DGCodeHostService\nmain/modules/gcode_host/"]
        XS2["ESP3DXStream\nmain/modules/gcode_host/"]
    end

    subgraph Flow["Couche de flux - une seule compilée par build"]
        CNC_F["Flux CNC\ntarget/cnc/modules/gcode_host/\ncrédit ok + planner + portes RX"]
        PRN_F["Flux imprimante 3D\ntarget/3dprinter/modules/gcode_host/\ncrédit ok + fenêtre RX"]
        NONE_F["Flux None\ntarget/none/modules/gcode_host/\nSquelettes permissifs"]
    end

    subgraph Handler["Gestionnaire - un seul compilé par build"]
        FNC["cnc_fluidnc\ntarget/cnc/fluidnc/"]
        GBH["cnc_grblhal\ntarget/cnc/grblhal/"]
        GBL["cnc_grbl\ntarget/cnc/grbl/"]
        MRL["marlin (travail préparatoire)\ntarget/3dprinter/marlin/"]
        NONE_H["none_target\ntarget/none/"]
    end

    GHS2 -->|gcodeHostFlow*| Flow
    GHS2 -->|esp3dGcodeHandler.*| Handler
```

---

## Système à double file

Le service hôte maintient deux files de flux indépendantes, traitées à chaque tick de 10 ms :

```mermaid
graph TB
    subgraph Scripts["_scripts - file immédiate / prioritaire"]
        S1["single_command"]
        S2["multiple_commands"]
        S3["fs_script / sd_script"]
    end

    subgraph Streams["_streams - file de tâches de fichiers à longue durée"]
        M1["fs_stream - tâche 1"]
        M2["fs_stream - tâche 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Flux actif\n_current_stream_ptr"]

    Scripts -->|"a la priorité"| SEL
    Streams -->|"repli si _scripts est vide"| SEL
    SEL --> ACT
```

Les scripts passent toujours en priorité devant les flux de fichier, aux états `ready_to_read_cursor` ou `paused`. Un flux de fichier mis en pause pendant l'exécution de scripts reprend automatiquement dès que la file de scripts est vidée.

---

## Machine à états des flux

Chaque flux en file traverse les états suivants (jusqu'à 4 étapes par tick de 10 ms) :

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor : fichier ouvert / commande prête
    ready_to_read_cursor --> read_cursor : aucune requête en attente
    ready_to_read_cursor --> pause : pause demandée
    read_cursor --> send_gcode_command : ligne G-code lue
    read_cursor --> end : cursor == totalSize
    send_gcode_command --> wait_for_ack : plafond de commandes en vol atteint
    send_gcode_command --> ready_to_read_cursor : crédits disponibles
    send_gcode_command --> ready_to_read_cursor : vanne de flux fermée - céder la main + sauvegarde de la ligne
    wait_for_ack --> ready_to_read_cursor : ok reçu
    wait_for_ack --> wait_for_ack : 2 s de silence, temps réel ? keepalive
    wait_for_ack --> error : erreur reçue, commande rejetée
    wait_for_ack --> error : délai dépassé 10 s, liaison perdue
    pause --> paused
    paused --> resume : notification de reprise
    resume --> paused : _resume_pending défini
    error --> end
    end --> [*]
```

Le keepalive `?` est envoyé sur le chemin de haute priorité (sans crédit de flux), de sorte que le délai de 10 s ne se déclenche que sur une liaison morte, et non pendant une pause d'avance ou une longue temporisation. Le même ping de 2 s protège une porte de flux fermée : si les pings restent sans réponse pendant 10 s, la liaison est déclarée perdue. Un `error:` est un accusé négatif portant exactement sur une ligne : un crédit est libéré, le flux courant et le flux de fichier principal passent à `error` (`command_rejected`) ; il n'y a pas de renvoi. Détails : [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "ACK, timeout, and errors".

---

## Portes de contrôle de flux CNC

`gcodeHostFlowCanSendLine()` évalue quatre conditions avant qu'une ligne G-code normale puisse être envoyée :

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"blocs du planner > seuil ?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ instantané de rx_bytes_free ?"}
    OK["✅ peut envoyer"]
    BLOCK["🚫 yield vers ready_to_read_cursor\n(save line - rafraîchissement des scripts Bf)"]

    SEND --> C1
    C1 -- Non  --> BLOCK
    C1 -- Oui --> C2
    C2 -- Non  --> BLOCK
    C2 -- Oui --> C3
    C3 -- Non  --> BLOCK
    C3 -- Oui --> C4
    C4 -- Non  --> BLOCK
    C4 -- Oui --> OK
```

| Porte | Seuil |
|------|-----------|
| **crédit ok** | `getStreamMaxInFlight()` — 4 pour FluidNC / grblHAL / GRBL |
| **Tampon du planificateur** | ≤ 5 blocs libres → bloqué (`kPlannerBlocksThreshold`) |
| **Fenêtre RX (limite stricte)** | `getStreamRxBufferSize()` — grblHAL : 1024 B, FluidNC : 256 B, GRBL : 128 B par défaut, mis à jour depuis `[OPT:]` |
| **Instantané des octets RX** | `|Bf:bytes|` du dernier rapport d'état |

Le flux pour imprimante 3D (base Marlin) ne conserve que le crédit ok (1 ligne en vol) et la même fenêtre RX par comptage de caractères (120 B) : le Marlin classique n'a pas de rapport du planificateur `|Bf:|`.

---

## Comparaison des gestionnaires de firmware

| Fonctionnalité | `cnc_grbl` | `cnc_fluidnc` | `cnc_grblhal` |
|---------|-----------|--------------|---------------|
| Rapport d'état | Interrogation `?` à intervalle | Rapport automatique (`$Report/Interval`) | Interrogation `?` / rapport automatique (`$481`) |
| Fichiers de la carte SD | SD du boîtier de commande uniquement (transmis en flux) | SD du firmware (`$SD/Run=`) | SD du firmware (commande d'exécution du firmware) |
| Machine à états du jeton MPG | Non | Non | Oui (4 états, `0x8B`) |
| Requêtes de retour à zéro | `$22` uniquement | Par axe (`$/axes/x/homing/…`) | `$22` + `$44`–`$49` |
| Format d'erreur | `error:N` (codes 1–38) | `error:N` (codes 1–152) | `error:N` (codes 1–88, 253) |
| Format d'alarme | `ALARM:N` (codes 1–9) | `[MSG:ERR:…]` détaillé | `ALARM:N` (codes 1–21) |
| Tampon RX | 128 B (depuis `[OPT:]`) | 256 B | 1024 B |
| Phases de démarrage | 4 phases | 6 phases | 10 phases |
| Exécution de macro | Flux depuis la SD du boîtier de commande | `$SD/Run=<path>` | Commande d'exécution du firmware |

---

## Priorité et contournement urgent

Les messages de haute priorité contournent entièrement le contrôle de flux :

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)\nContournement du flux - TX en tête\n(en temps réel : !, ~, 0x18, 0x85, ?)"]
    QUEUE["File RX normale\nMachine à états du flux + contrôle de flux"]

    MSG --> CHK
    CHK -- Oui --> URG
    CHK -- Non --> QUEUE
```

---

## Lignes perdues, débordement d'entrée et réinitialisations

Une ligne perdue à l'aller ou au retour vers la commande rompt la comptabilisation des crédits ok (un `ok` n'arrive jamais, ou arrive pour une ligne que l'hôte ne connaît pas). L'hôte traite chaque perte explicitement au lieu d'attendre un délai d'expiration. La détection ne fait aucune allocation et fonctionne depuis n'importe quelle tâche (`main/core/esp3d_client.cpp`) ; la tâche hôte consomme les drapeaux dans `handle()`.

| Événement | Détection | Réaction de l'hôte |
|---|---|---|
| **Saturation de la mémoire** (cas A) — une ligne d'entrée refusée parce que le tas est inférieur à la réserve d'admission (6144 B libres / 2048 B pour le plus grand bloc ; lignes vitales de la liaison CNC jusqu'à 3072 / 1024 B) | `esp3d_rx_overflow_raise()` | Purge complète de toutes les files, alerte critique, **entrée fermée** : toute entrée, à l'exception de la liaison CNC et des commandes temps réel de sécurité uniques (`! ~ ? 0x18 0x85`), est refusée jusqu'à ce que l'utilisateur appuie sur Restart ou Recover. L'icône d'état du firmware et l'écran affichent `ERROR` tant que l'entrée est fermée |
| **Débordement du tampon local** (cas B) — une file d'une origine pleine alors que la mémoire est correcte | `esp3d_rx_buffer_lost(origin)` | Seule cette origine est purgée, avis non bloquant ; un travail SD provenant d'une autre origine continue |
| **Ligne destinée à la commande non envoyée** (erreur d'écriture, file TX pleine sur le client de sortie CNC) | `esp3d_tx_line_lost(client)` | Réinitialisation du flux, flux arrêtés, avis "Lines to CNC not sent: stream stopped" |
| **Ligne d'entrée isolée abandonnée** en cas de mémoire faible (sans rafale) | `esp3d_rx_isolated_drop_take()` | Ligne abandonnée, aucune purge ; avertissement "Low memory: command dropped" (au plus une fois par 10 s) |
| **Réinitialisation de la session de la commande** — bannière de bienvenue après une réinitialisation logicielle ou un redémarrage de la commande | le gestionnaire de firmware appelle `gcodeHostService.requestControllerSessionReset()` | `consumeControllerSessionReset()` réinitialise l'état de l'hôte ; un travail en cours est interrompu avec un message |
| **Restart / Recover par l'utilisateur** (écran d'état du firmware, alerte critique) | `gcodeHostService.resetAll()` | Attend jusqu'à 500 ms que le tick de l'hôte soit inactif, vide toutes les files, efface les drapeaux de débordement, **rouvre l'entrée**, efface l'alerte critique. Si c'est refusé (délai dépassé), la réinitialisation logicielle envoyée ensuite déclenche quand même le chemin de réinitialisation de session |

Les purges appelées depuis d'autres tâches (`resetAll()`, `purgeByOrigin()`, `purgeByRequestId()`) s'exécutent sous la même exclusion que le tick de l'hôte (`_emergency_stopping` + attente de l'inactivité). Détails : [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) ("Purges from another task") et [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3 "Low-memory admission guard".

---

## Carte des fichiers sources

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h/.cpp   ← ESP3DGCodeHostService, dual queues, state machine
├── esp3d_gcode_host_types.h          ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h/.cpp             ← ESP3DXStream, transport orchestrator

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← CNC flow gates (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← Permissive stubs (TARGET_FW_NONE)

main/target/cnc/fluidnc/
└── esp3d_gcode_handler_service.h/.cpp ← FluidNC protocol handler

main/target/cnc/grbl/
└── esp3d_gcode_handler_service.h/.cpp ← GRBL 1.1 protocol handler

main/target/cnc/grblhal/
└── esp3d_gcode_handler_service.h/.cpp ← grblHAL protocol handler

main/target/3dprinter/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← 3D printer flow (ok credit + RX window)

main/target/3dprinter/marlin/
└── esp3d_gcode_handler_service.h/.cpp ← Marlin protocol handler (groundwork)

main/target/none/
└── esp3d_gcode_handler_service.h/.cpp ← Null stub handler (inline methods; the .cpp only defines the global instance)

main/core/esp3d_client.cpp            ← Low-memory admission guard, lost-line / overflow flags
```

---

## Documentation des composants principaux

| Document | Sujet |
|----------|-------|
| `docs/architecture/gcode_host_architecture.md` | Séparation flux cœur + domaine, câblage CMake, périmètre de test |
| `docs/architecture/gcode_host_streaming_flow.md` | Détails de la machine à états, sémantique pause/reprise/abandon, portes de flux |
| `docs/architecture/esp3d_message_priority_system.md` | Routage des messages normaux vs haute priorité |
| `docs/architecture/connection_management.md` | Cycle de vie du transport, état de la connexion |
| `docs/features/feature_resource_matrix.md` | Compatibilité des fonctionnalités, modèle d'utilisation WiFi/CNC |
| `docs/guides/esp32_memory_constraints.md` | Tas, fragmentation, règles d'allocation pour les nœuds de flux |
| `docs/guides/esp3d_log_guide.md` | Macros `esp3d_log`, instrumentation du flux |
| `docs/ongoing_reflection/input_overflow_postmortem.md` | Cas de dépassement d'entrée A / B, S7 (anneau UART), S21 (perte TX), statut des tests |

## Modules liés

- [none_target](none_target.md)


## Documents de conception (dépôt)

- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)
