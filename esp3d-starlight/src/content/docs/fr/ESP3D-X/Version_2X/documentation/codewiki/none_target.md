---
title: "None Target — Stub de firmware CNC nul"
---

# None Target — Stub de firmware CNC nul

Le module `none_target` est la **cible de firmware nulle** pour la couche [Intégration du firmware CNC](CNC_Firmware_Integration.md). Elle fournit des implémentations stub no-op, sûres à la compilation, de chaque interface requise par le [service hôte GCode](gcode_host.md) et sa couche de contrôle de flux, ce qui permet au firmware d'être compilé et d'exécuter sans aucun backend de firmware CNC actif (ni FluidNC, ni Grbl, ni GrblHAL).

**Lisez d'abord ceci :**

- [`gcode_host.md`](gcode_host.md) — ordonnanceur central ; comment la tâche hôte appelle les hooks du handler et du flux
- [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) — la véritable implémentation du contrôle de flux que ce module remplace à l'édition de liens
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — tableau des couches ; sélection de la cible CMake ; pourquoi la séparation se fait à l'édition de liens et non à l'exécution

---

## Ce que fait ce module

`none_target` satisfait les deux interfaces d'édition de liens que chaque compilation de firmware doit fournir :

1. **`ESP3DGCodeHandlerService`** — le singleton du handler appelé par la tâche hôte pour la classification des commandes, la détection des ACK, les chaînes de démarrage et le cycle de vie de la session firmware.
2. **fonctions `gcodeHostFlow*`** — les hooks de portes de flux appelés par la tâche hôte à chaque envoi, ACK, NACK et réinitialisation.

Toutes les implémentations sont de purs no-op ou renvoient des constantes sûres. Aucun transport n'est ouvert, aucun GCode n'est envoyé et aucune réponse firmware n'est analysée.

---

## Placement dans l'architecture

```mermaid
graph TD
    subgraph "Sélection à la compilation - CMake"
        CNC["target/cnc/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(vrai flux : crédit ok + portes planner/RX)"]
        NONE["<b>target/none/modules/gcode_host/</b><br/><b>esp3d_gcode_host_flow.cpp</b><br/>(stubs permissifs ← ce module)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stub - Marlin futur ⬜)"]
    end

    subgraph "Sélection du handler - CMake"
        H_CNC["target/cnc/{fluidnc|grbl|grblhal}/<br/>esp3d_gcode_handler_service.h/.cpp"]
        H_NONE["<b>target/none/</b><br/><b>esp3d_gcode_handler_service.h</b><br/>(stub inline ← ce module)"]
    end

    subgraph "Core GCode Host (partagé)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/"]
    end

    HOST -- "gcodeHostFlow*()" --> NONE
    HOST -- "esp3dGcodeHandler.*" --> H_NONE
```

CMake lie **exactement une** implémentation de flux et **exactement un** handler par build :

```
TARGET_FW_NONE  →  target/none/modules/gcode_host/   (flow stubs)
                   target/none/                        (handler stub)

TARGET_FW_GRBL / GRBLHAL / FLUIDNC
                →  target/cnc/modules/gcode_host/     (real flow)
                   target/cnc/{grbl|grblhal|fluidnc}/  (real handler)
```

---

## Fichiers sources

```
main/target/none/
├── esp3d_gcode_handler_service.h          ← stub handler class + enums (header-only)
└── modules/gcode_host/
    └── esp3d_gcode_host_flow.cpp          ← no-op flow-control functions
```

---

## `esp3d_gcode_handler_service.h` — Stub de handler

### Enums

Les deux énumérations sont déclarées ici et doivent également exister dans chaque en-tête de handler réel afin que les sites d'appel se compilent de manière identique, quelle que soit la cible sélectionnée.

#### `FW_GCodeCommand`

```cpp
enum class FW_GCodeCommand : uint8_t {
  reset_stream_numbering = 0,
};
```

Identifie les commandes injectées au niveau du firmware. `getFwCommandString()` renvoie `""` pour chaque valeur de la cible none.

#### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
  unknown  = -1,
  normal   =  0,
  realtime =  1
};
```

Classifie une ligne GCode comme mise en file ou temps réel. La cible none traite chaque commande comme `unknown` et n'achemine jamais de trafic temps réel.

---

### `ESP3DGCodeHandlerService`

Une classe `final` sans état membre. Chaque méthode est définie inline dans l'en-tête. Une instance globale est déclarée à la portée du fichier :

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

#### Méthodes du cycle de vie

| Méthode | Retour | Comportement |
|---|---|---|
| `begin()` | `true` | Signale toujours un succès ; aucune initialisation réelle. |
| `handle()` | — | No-op ; appelée périodiquement par la tâche hôte. |
| `end()` | — | No-op ; appelée à l'arrêt. |
| `started()` | `false` | Indique qu'aucune session firmware n'est active. La tâche hôte l'utilise pour ignorer la boucle de streaming actif. |

#### Classification des commandes

| Méthode | Retour | Comportement |
|---|---|---|
| `getType(const char *)` | `ESP3DDataType::unknown` | Aucune analyse ; chaque ligne est opaque. |
| `isRealTimeCommand(const char *)` *(statique)* | `false` | Aucune commande temps réel reconnue. |
| `hasMultiLineReport(const char *)` | `false` | Aucune réponse multiligne attendue. |
| `processCommand(const char *)` | `false` | La commande est supprimée silencieusement. |

#### Requêtes ACK / contrôle de flux

Elles sont appelées par la tâche hôte et par la couche de contrôle de flux. Les valeurs de la cible none sont choisies pour que l'hôte ne se bloque jamais en attendant des événements qui n'arriveront jamais.

| Méthode | Retour | Pourquoi cette valeur |
|---|---|---|
| `isAckNeeded()` | `false` | Aucun ACK en attente → l'hôte n'entre jamais dans `wait_for_ack`. |
| `hasAck(const char *)` | `true` | Chaque ligne reçue est traitée comme un ACK implicite ; aucun crédit n'est conservé indéfiniment. |
| `getLineResend()` | `0` | Aucun renvoi de ligne jamais demandé. |
| `getStreamMaxInFlight() const` | `1` | Fenêtre conservatrice ; garde la boucle de flux de l'hôte trivialement correcte si elle est un jour appelée. |
| `canAcceptStreamLine(size_t) const` | `true` | Toujours prêt ; aucune contre-pression du transport. |

#### Communication

| Méthode | Retour | Comportement |
|---|---|---|
| `sendGcode(const char *, ...)` | `false` | Le GCode est supprimé silencieusement ; aucun transport associé. |
| `forwardToScreen(const char *)` | `false` | Rien à transmettre ; aucune réponse firmware n'arrive. |
| `getLastError()` | `""` | Aucun état d'erreur suivi. |

#### Démarrage et diagnostics

| Méthode | Retour | Comportement |
|---|---|---|
| `getInitCommand()` | `""` | Aucune chaîne d'initialisation propre au firmware. |
| `sendStartupCommands()` | `false` | Aucune commande envoyée. |
| `resetStartupCommandsSent()` | — | No-op. |
| `sendPingCommand()` | `false` | Aucun keepalive envoyé. |
| `updateReportingInterval(uint32_t)` | `false` | Aucun rapport configuré. |
| `getFwCommandString(FW_GCodeCommand)` | `""` | Aucune chaîne de commande firmware définie. |

---

## `esp3d_gcode_host_flow.cpp` — Stubs de contrôle de flux

Fournit les implémentations no-op des fonctions hook de portes de flux déclarées dans `esp3d_gcode_host_flow.h`. Le module [cnc_gcode_host_flow](cnc_gcode_host_flow.md) fournit les véritables implémentations pour les compilations CNC ; la cible none les remplace à l'édition de liens.

### Fonctions

| Fonction | Renvoie | Comportement par rapport à l'implémentation réelle |
|---|---|---|
| `gcodeHostFlowReset()` | — | No-op. Réel : met `pending_ok` à zéro de façon atomique, vide l'anneau des éléments en vol et réinitialise `inflight_bytes`. |
| `gcodeHostFlowCanSendLine(size_t line_len)` | `true` | Autorise toujours l'envoi ; `line_len` ignoré. Réel : vérifie quatre portes concurrentes (crédit ok, blocs du planner, fenêtre RX, instantané des octets RX). |
| `gcodeHostFlowOnLineSent(const char *cmd)` | — | No-op ; `cmd` est ignoré. Réel : incrémente `pending_ok` et pousse la longueur en octets sur le fil dans l'anneau en vol lorsque `hasAck(cmd)` est vrai. |
| `gcodeHostFlowOnAck()` | — | No-op. Réel : décrémente `pending_ok`, retire l'entrée la plus ancienne de l'anneau et réduit `inflight_bytes`. |
| `gcodeHostFlowOnNack()` | — | No-op. Réel : même comptabilisation que `OnAck` ; `error:N` libère un crédit. |
| `gcodeHostFlowOnError()` | — | No-op. Réel : appelle `gcodeHostFlowReset()`. |
| `gcodeHostFlowAtInFlightCap()` | `false` | Signale que la fenêtre est toujours ouverte. Réel : renvoie `true` lorsque `pending_ok >= getStreamMaxInFlight()`. |
| `gcodeHostFlowPendingOk()` | `0` | Aucune ligne en vol suivie. Réel : renvoie `s_pending_ok` sous mutex ; l'hôte l'utilise pour décider s'il doit entrer dans `wait_for_ack`. |

> **Remarque :** `gcodeHostFlowReset()` est présent dans ce stub de cible none. La fonction est également appelée dans le [cnc_gcode_host_flow](cnc_gcode_host_flow.md) réel, mais y est listée comme une réinitialisation interne déclenchée par `gcodeHostFlowOnError()` — le stub none et l'implémentation réelle partagent la même déclaration publique dans `esp3d_gcode_host_flow.h`.

---

## Valeurs par défaut conservatrices — justification

Les valeurs de retour du stub sont choisies pour maintenir la [tâche hôte GCode](gcode_host.md) dans un état d'inactif sûr, quel que soit le nombre de fois où elle s'exécute :

| Valeur du stub | Effet |
|---|---|
| `started()` → `false` | L'hôte ignore complètement la boucle de streaming actif. |
| `gcodeHostFlowCanSendLine()` → `true` | Aucun interblocage si l'hôte itère ; aucune ligne en attente enregistrée, aucun livelock. |
| `gcodeHostFlowAtInFlightCap()` → `false` | L'hôte n'entre jamais dans `wait_for_ack` après un envoi no-op. |
| `hasAck()` → `true`, `gcodeHostFlowPendingOk()` → `0` | Aucune ligne n'est jamais renvoyée ou conservée en attente d'un ACK qui n'arrivera jamais. |
| `isAckNeeded()` → `false` | Garde redondante cohérente au niveau de l'hôte. |
| `getStreamMaxInFlight()` → `1` | Satisfait de façon triviale toute vérification `pending_ok < max_in_flight`. |

---

## Empreinte mémoire

Toutes les méthodes de `ESP3DGCodeHandlerService` sont `inline` dans l'en-tête ; aucune unité de traduction n'est générée pour la classe elle-même. `esp3d_gcode_host_flow.cpp` compile en huit fonctions triviales, dont plusieurs se réduisent à une seule instruction `ret`.

Aucune allocation dynamique, aucun objet FreeRTOS, aucun mutex, aucun état statique. La cible none ajoute une taille de code négligeable à l'image firmware.

---

## Voir aussi

| Document | Relation |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Module gcode_host complet : ordonnanceur, files doubles, machine à états, comment les hooks de flux sont appelés |
| [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) | Implémentation réelle du flux — liée à la place de ce fichier pour les cibles CNC ; décrit les quatre portes et l'anneau en vol |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Tableau des couches, sélection CMake, règles de performance, voie future de l'imprimante 3D |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Vue d'ensemble du module parent |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | Handler FluidNC — `processStatus()`, `hasAck()`, cache de tampon |
| [`cnc_grblhal.md`](cnc_grblhal.md) | Handler GrblHAL |
| [`cnc_grbl.md`](cnc_grbl.md) | Handler GRBL |
