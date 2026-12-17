---
title: "Module de rendu — Documentation pour développeurs"
---

# Module de rendu — Documentation pour développeurs

> **Périmètre :** `main/modules/rendering/` — sink interne du bus de messages qui distribue les commandes au gestionnaire GCode CNC
> **Dernière mise à jour :** 2026-09-03

---

## Vue d'ensemble

Le module de rendu est un **client de transport** interne qui fait le lien entre le bus de messages du firmware et le gestionnaire GCode CNC actif. Il suit le même contrat `ESP3DClient` que tous les transports filaires (série, BT, socket, WebSocket), mais au lieu de transmettre les données à un appareil externe, il livre les commandes localement à `esp3dGcodeHandler`.

Il constitue le point de livraison final des commandes qui doivent être exécutées sur le boîtier de commande lui-même — actualisations d'affichage déclenchées par des réponses GCode, résultats d'interrogation d'état et opérations locales de ce type.

---

## Position dans l'architecture

```
ESP3DCommands / other clients
         │
         │  renderingClient.process(ESP3DMessage*)
         ▼
 ESP3DRenderingClient  ←── RX queue  (pthread_mutex protected)
         │
         │  FreeRTOS task  esp3d_rendering_rx_task  (10 ms poll)
         ▼
    esp3dGcodeHandler.processCommand(char*)
         │
         ▼
 Active CNC target  (FluidNC / grbl / grblHAL)
```

Le client de rendu se situe dans la couche **Communication Transports**, aux côtés des autres implémentations de `ESP3DClient`. Contrairement à elles, il n'a aucun point d'accès physique ou réseau — c'est un sink purement interne au processus.

---

## Structure des fichiers

```
main/modules/rendering/
├── esp3d_rendering_client.h    — class declaration, global extern
└── esp3d_rendering_client.cpp  — implementation, FreeRTOS task entry
```

---

## Composants principaux

### Classe `ESP3DRenderingClient`

**Fichier :** `main/modules/rendering/esp3d_rendering_client.h`

Il hérite de `ESP3DClient` (voir [esp3d_core.md](esp3d_core.md), `main/core/includes/esp3d_client.h`), qui fournit les primitives de file de messages RX/TX et l'enregistrement du mutex.

```cpp
class ESP3DRenderingClient : public ESP3DClient {
 public:
  bool    begin();
  void    handle();
  void    end();
  void    process(ESP3DMessage* msg);
  void    flush();       // deprecated — no-op
  bool    started();
 private:
  TaskHandle_t      _xHandle;
  bool              _started;
  SemaphoreHandle_t _xGuiSemaphore;
  pthread_mutex_t   _rx_mutex;
};

extern ESP3DRenderingClient renderingClient;
```

Une seule instance globale `renderingClient` est définie dans le fichier `.cpp`. Le reste du firmware lui achemine les commandes en appelant `renderingClient.process(msg)`.

---

### Tâche `esp3d_rendering_rx_task`

**Fichier :** `main/modules/rendering/esp3d_rendering_client.cpp`

Point d'entrée de la tâche FreeRTOS créée par `begin()`. Elle s'exécute indéfiniment à intervalle fixe de 10 ms et appelle `renderingClient.handle()` à chaque tick.

```c
static void esp3d_rendering_rx_task(void *pvParameter) {
    while (1) {
        esp3d_hal::wait(10);
        renderingClient.handle();
    }
    vTaskDelete(NULL);  // never reached
}
```

Les paramètres de la tâche proviennent de `tasks_def.h` :

| Constante | Rôle |
|---|---|
| `ESP3D_RENDERING_RX_TASK_SIZE` | Taille de pile (octets) |
| `ESP3D_RENDERING_TASK_PRIORITY` | Priorité FreeRTOS |
| `ESP3D_RENDERING_TASK_CORE` | Affinité de cœur CPU (0 ou 1) |

> **Contrainte LVGL :** LVGL s'exécute exclusivement sur le Core 1. Vérifiez que `ESP3D_RENDERING_TASK_CORE` n'épingle pas cette tâche au Core 1, sauf si cela est explicitement coordonné avec le planificateur de tâches LVGL. Voir [screen_base_infrastructure.md](screen_base_infrastructure.md).

---

## Cycle de vie

### `begin()`

1. Appelle `end()` — garantit un état propre même en cas de réentrée.
2. Appelle `setRxMaxSize(4096)` — limite chaque message RX à 4 096 octets.
3. Initialise `_rx_mutex` (POSIX `pthread_mutex_t`) et l'enregistre auprès de la classe de base via `setRxMutex()`.
4. Crée `_xGuiSemaphore` (sémaphore mutex FreeRTOS) — sérialise la distribution des commandes dans `handle()`.
5. Positionne `_started = true`.
6. Lance `esp3d_rendering_rx_task` via `esp3d_task_create_pinned()`.
7. Appelle `flush()` (no-op).

Retourne `true` en cas de succès. Retourne `false` et positionne `_started = false` si la création du mutex ou de la tâche échoue.

### `end()`

1. Si la tâche est démarrée : appelle `flush()` (no-op), remet `_started` à zéro, vide la file RX avec `clearRxQueue()`, attend 1 000 ms que les opérations en cours se terminent, puis détruit `_rx_mutex`.
2. Supprime le handle de la tâche FreeRTOS via `vTaskDelete()` s'il est défini.

### `flush()`

Obsolète. Actuellement un no-op. Conservé pour respecter le contrat d'interface `ESP3DClient` utilisé par les autres transports.

---

## Flux de messages

### `process(ESP3DMessage* msg)` — livraison entrante

Appelé par `ESP3DCommands` ou tout autre client pour livrer une commande au client de rendu.

1. **Chemin normal :** `addRxData(msg)` met le message en file. Terminé.
2. **Récupération si la file est pleine :** si `addRxData` échoue, que `_started` est vrai et que la file n'est pas vide, la méthode défile et distribue immédiatement les anciens messages (`esp3dGcodeHandler.processCommand()` + `deleteMsg()`) jusqu'à ce qu'assez d'octets soient libérés, puis réessaie `addRxData`.
3. **Échec :** si la récupération échoue ou si le client n'est pas démarré, le message est supprimé avec `deleteMsg()` et une erreur est journalisée via `esp3d_log_e`.

Cette stratégie de récupération privilégie la livraison du nouveau message à la préservation de la contre-pression, ce qui convient au modèle de commandes en temps réel du boîtier de commande.

### `handle()` — distribution (appelé depuis la tâche, toutes les 10 ms)

1. Retourne immédiatement si `_started` est faux ou si la file RX est vide.
2. Prend `_xGuiSemaphore` (bloquant, `portMAX_DELAY`).
3. Dépile un message de la file avec `popRx()`.
4. Appelle `esp3dGcodeHandler.processCommand((char*)msg->data)`.
5. Libère le message avec `deleteMsg(msg)`.
6. Libère `_xGuiSemaphore`.

**Un message par tick** est intentionnel. Cela borne le budget CPU par tick et empêche le traitement des commandes de priver les autres tâches de ressources. Ne traitez pas plusieurs messages par lot lors d'un appel à `handle()` sans réévaluer le budget de priorité de la tâche.

---

## Sécurité des threads

Deux primitives de verrouillage distinctes sont utilisées pour des portées différentes :

| Primitive | Protège | Remarques |
|---|---|---|
| `pthread_mutex_t _rx_mutex` | Mise en file / défilement de la file RX | Enregistrée auprès de la classe de base `ESP3DClient` via `setRxMutex()` |
| `SemaphoreHandle_t _xGuiSemaphore` | L'appel à `esp3dGcodeHandler.processCommand()` dans `handle()` | Empêche une distribution réentrante |

Le sémaphore est toujours pris *après* le défilement d'un message depuis la file (protégée par le mutex), de sorte que les deux primitives ne peuvent pas se bloquer mutuellement — le mutex RX est libéré avant l'acquisition du sémaphore.

---

## Dépendances

| Dépendance | Symbole | Défini dans |
|---|---|---|
| `ESP3DClient` (classe de base) | `addRxData`, `popRx`, `getRxMsgsCount`, `setRxMaxSize`, `setRxMutex`, `clearRxQueue`, `deleteMsg` | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_client.h` |
| `esp3dGcodeHandler` | `processCommand(char*)` | [cnc_fluidnc.md](cnc_fluidnc.md) / [cnc_grbl.md](cnc_grbl.md) / [cnc_grblhal.md](cnc_grblhal.md) — `main/target/cnc/*/esp3d_gcode_handler_service.h` |
| `esp3d_hal::wait()` | Retard de tâche de 10 ms | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_hal.h` |
| `esp3d_task_create_pinned` | Aide à la création de tâche épinglée sur un cœur | `esp3d_task_create.h` |
| `ESP3DCommands` | Achemine les messages vers ce client | [esp3d_commands.md](esp3d_commands.md) — `main/core/includes/esp3d_commands.h` |
| `esp3d_log` / `esp3d_log_e` / `esp3d_log_w` | Macros de journalisation structurée | [esp3d_log.md](esp3d_log.md) — `components/esp3d_log/` |
| FreeRTOS | `TaskHandle_t`, `xSemaphoreCreateMutex`, `xSemaphoreTake`, `xSemaphoreGive`, `vTaskDelete` | ESP-IDF |
| `pthread_mutex_t` | Mutex POSIX pour la file RX | Couche POSIX d'ESP-IDF |

---

## Relation avec les autres transports

Tous les transports implémentent `ESP3DClient`. Le client de rendu est le seul à n'avoir aucun point d'accès externe :

| Transport | Point d'accès externe | Docs |
|---|---|---|
| `ESP3DSerialClient` | UART | [serial_client.md](serial_client.md) |
| `ESP3DBTSerialClient` | Bluetooth SPP | [bluetooth_serial.md](bluetooth_serial.md) |
| `ESP3DBTBleClient` | Bluetooth BLE GATT | [bluetooth_ble.md](bluetooth_ble.md) |
| `ESP3DUsbSerialClient` | Série USB OTG | [usb_serial.md](usb_serial.md) |
| `ESP3DSocketClient` | WiFi TCP | [socket_server.md](socket_server.md) |
| `ESP3DSocketServer` | WiFi TCP (serveur) | [socket_server.md](socket_server.md) |
| `ESP3DWebsocketClient` | WebSocket | [websocket_client.md](websocket_client.md) |
| **`ESP3DRenderingClient`** | **Gestionnaire GCode local (interne au processus)** | **ce fichier** |

Les règles d'exclusion au moment de la compilation, qui déterminent les transports pouvant coexister, sont appliquées dans `cmake/sanity_check.cmake` et documentées dans `docs/features/feature_resource_matrix.md` du projet principal.

---

## Contraintes

- **Aucun appel LVGL dans ce module.** Le client de rendu achemine vers le gestionnaire GCode, et non vers la couche interface. Toute interaction LVGL qui en découle doit se produire dans le gestionnaire GCode, sur le cœur approprié.
- **Aucune opération bloquante dans `handle()`** au-delà de l'attente du sémaphore. Le traitement lourd appartient à la tâche du gestionnaire GCode, pas ici.
- **Mémoire :** les objets `ESP3DMessage` sont alloués dans le tas. Gardez les charges utiles dans la limite RX de 4 096 octets. Sur les builds contraints (mode Bluetooth, ~10 KB de tas libre), la pression d'allocation est maximale. Voir `docs/guides/esp32_memory_constraints.md` du projet principal.
- **Un seul message par tick** limite la charge par conception. Ne modifiez pas cela sans réévaluer le timing des tâches pour l'ensemble des transports actifs.
