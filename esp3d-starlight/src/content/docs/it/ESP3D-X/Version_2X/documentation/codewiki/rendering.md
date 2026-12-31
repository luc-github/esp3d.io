---
title: "Modulo di rendering — Documentazione per sviluppatori"
---

# Modulo di rendering — Documentazione per sviluppatori

> **Ambito:** `main/modules/rendering/` — sink interno del message bus che distribuisce i comandi all'handler GCode della CNC
> **Ultimo aggiornamento:** 2026-09-03

---

## Panoramica

Il modulo di rendering è un **client di trasporto** interno che collega il message bus del firmware all'handler GCode della CNC attivo. Segue lo stesso contratto `ESP3DClient` di ogni altro trasporto su linea (seriale, BT, socket, WebSocket), ma invece di inoltrare i dati a un dispositivo esterno consegna i comandi localmente a `esp3dGcodeHandler`.

È il punto di consegna finale per i comandi che devono essere eseguiti sulla pulsantiera stessa: aggiornamenti del display innescati dalle risposte GCode, risultati del polling di stato e operazioni simili distribuite localmente.

---

## Posizione nell'architettura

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

Il client di rendering si trova nel livello **Communication Transports** insieme alle altre implementazioni di `ESP3DClient`. A differenza di queste, non ha un endpoint fisico o di rete: è un sink puramente in-process.

---

## Struttura dei file

```
main/modules/rendering/
├── esp3d_rendering_client.h    — class declaration, global extern
└── esp3d_rendering_client.cpp  — implementation, FreeRTOS task entry
```

---

## Componenti principali

### Classe `ESP3DRenderingClient`

**File:** `main/modules/rendering/esp3d_rendering_client.h`

Eredita da `ESP3DClient` (vedi [esp3d_core.md](esp3d_core.md), `main/core/includes/esp3d_client.h`), che fornisce le primitive della coda di messaggi RX/TX e la registrazione del mutex.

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

Un'unica istanza globale `renderingClient` è definita nel file `.cpp`. Il resto del firmware instrada i comandi verso di essa chiamando `renderingClient.process(msg)`.

---

### Task `esp3d_rendering_rx_task`

**File:** `main/modules/rendering/esp3d_rendering_client.cpp`

Il punto di ingresso del task FreeRTOS creato da `begin()`. Esegue all'infinito con un intervallo fisso di 10 ms, chiamando `renderingClient.handle()` a ogni tick.

```c
static void esp3d_rendering_rx_task(void *pvParameter) {
    while (1) {
        esp3d_hal::wait(10);
        renderingClient.handle();
    }
    vTaskDelete(NULL);  // never reached
}
```

I parametri del task provengono da `tasks_def.h`:

| Costante | Ruolo |
|---|---|
| `ESP3D_RENDERING_RX_TASK_SIZE` | Dimensione dello stack (byte) |
| `ESP3D_RENDERING_TASK_PRIORITY` | Priorità FreeRTOS |
| `ESP3D_RENDERING_TASK_CORE` | Affinità al core CPU (0 o 1) |

> **Vincolo LVGL:** LVGL esegue esclusivamente sul Core 1. Verifica che `ESP3D_RENDERING_TASK_CORE` non fissi questo task al Core 1, a meno che non sia esplicitamente coordinato con lo scheduler dei task LVGL. Vedi [screen_base_infrastructure.md](screen_base_infrastructure.md).

---

## Ciclo di vita

### `begin()`

1. Chiama `end()`: garantisce una situazione pulita anche in caso di nuova chiamata.
2. Chiama `setRxMaxSize(4096)`: limita ogni messaggio RX a 4 096 byte.
3. Inizializza `_rx_mutex` (`pthread_mutex_t` POSIX) e lo registra nella classe base tramite `setRxMutex()`.
4. Crea `_xGuiSemaphore` (semaforo mutex FreeRTOS): serializza la distribuzione dei comandi in `handle()`.
5. Imposta `_started = true`.
6. Crea `esp3d_rendering_rx_task` tramite `esp3d_task_create_pinned()`.
7. Chiama `flush()` (operazione che non fa nulla).

Restituisce `true` in caso di successo. Restituisce `false` e imposta `_started = false` se la creazione del mutex o del task non riesce.

### `end()`

1. Se è avviato: chiama `flush()` (operazione che non fa nulla), azzera `_started`, svuota la coda RX con `clearRxQueue()`, attende 1 000 ms che le operazioni in corso si completino, poi distrugge `_rx_mutex`.
2. Elimina l'handle del task FreeRTOS tramite `vTaskDelete()` se è impostato.

### `flush()`

Deprecato. Attualmente non fa nulla. Mantenuto per soddisfare il contratto dell'interfaccia `ESP3DClient` usato dagli altri trasporti.

---

## Flusso dei messaggi

### `process(ESP3DMessage* msg)` — consegna in ingresso

Chiamato da `ESP3DCommands` o da qualsiasi altro client per consegnare un comando al client di rendering.

1. **Percorso normale:** `addRxData(msg)` accoda il messaggio. Fatto.
2. **Recupero da coda piena:** se `addRxData` non riesce, `_started` è true e la coda non è vuota, il metodo estrae e distribuisce immediatamente i messaggi vecchi (`esp3dGcodeHandler.processCommand()` + `deleteMsg()`) finché non sono stati liberati abbastanza byte, poi riprova con `addRxData`.
3. **Fallimento:** se il recupero non riesce o il client non è avviato, il messaggio viene eliminato con `deleteMsg()` e un errore viene registrato tramite `esp3d_log_e`.

Questa strategia di recupero dà priorità alla consegna del nuovo messaggio rispetto al mantenimento del back-pressure, il che si adatta al modello di comandi in tempo reale della pulsantiera.

### `handle()` — distribuzione (chiamato dal task, ogni 10 ms)

1. Esce immediatamente se `_started` è false o la coda RX è vuota.
2. Acquisisce `_xGuiSemaphore` (in modo bloccante, `portMAX_DELAY`).
3. Estrae un messaggio dalla coda con `popRx()`.
4. Chiama `esp3dGcodeHandler.processCommand((char*)msg->data)`.
5. Libera il messaggio con `deleteMsg(msg)`.
6. Rilascia `_xGuiSemaphore`.

**Un messaggio per tick** è una scelta deliberata. Limita il budget CPU per tick ed evita che l'elaborazione dei comandi affami gli altri task. Non elaborare più messaggi in batch per ogni chiamata di `handle()` senza rivalutare il budget di priorità del task.

---

## Sicurezza dei thread

Vengono usate due primitive di locking separate per ambiti diversi:

| Primitiva | Protegge | Note |
|---|---|---|
| `pthread_mutex_t _rx_mutex` | Accodamento / estrazione dalla coda RX | Registrata nella classe base `ESP3DClient` tramite `setRxMutex()` |
| `SemaphoreHandle_t _xGuiSemaphore` | Chiamata a `esp3dGcodeHandler.processCommand()` in `handle()` | Impedisce la distribuzione rientrante |

Il semaforo viene sempre acquisito *dopo* che un messaggio è stato estratto dalla coda (protetta dal mutex), quindi le due primitive non possono andare in deadlock: il mutex RX viene rilasciato prima dell'acquisizione del semaforo.

---

## Dipendenze

| Dipendenza | Simbolo | Definita in |
|---|---|---|
| `ESP3DClient` (classe base) | `addRxData`, `popRx`, `getRxMsgsCount`, `setRxMaxSize`, `setRxMutex`, `clearRxQueue`, `deleteMsg` | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_client.h` |
| `esp3dGcodeHandler` | `processCommand(char*)` | [cnc_fluidnc.md](cnc_fluidnc.md) / [cnc_grbl.md](cnc_grbl.md) / [cnc_grblhal.md](cnc_grblhal.md) — `main/target/cnc/*/esp3d_gcode_handler_service.h` |
| `esp3d_hal::wait()` | Attesa di 10 ms del task | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_hal.h` |
| `esp3d_task_create_pinned` | Helper per la creazione di task fissati a un core | `esp3d_task_create.h` |
| `ESP3DCommands` | Instrada i messaggi verso questo client | [esp3d_commands.md](esp3d_commands.md) — `main/core/includes/esp3d_commands.h` |
| `esp3d_log` / `esp3d_log_e` / `esp3d_log_w` | Macro di logging strutturato | [esp3d_log.md](esp3d_log.md) — `components/esp3d_log/` |
| FreeRTOS | `TaskHandle_t`, `xSemaphoreCreateMutex`, `xSemaphoreTake`, `xSemaphoreGive`, `vTaskDelete` | ESP-IDF |
| `pthread_mutex_t` | Mutex POSIX per la coda RX | Livello POSIX di ESP-IDF |

---

## Relazione con gli altri trasporti

Tutti i trasporti implementano `ESP3DClient`. Il client di rendering è l'unico senza endpoint esterno:

| Trasporto | Endpoint esterno | Documentazione |
|---|---|---|
| `ESP3DSerialClient` | UART | [serial_client.md](serial_client.md) |
| `ESP3DBTSerialClient` | Bluetooth SPP | [bluetooth_serial.md](bluetooth_serial.md) |
| `ESP3DBTBleClient` | Bluetooth BLE GATT | [bluetooth_ble.md](bluetooth_ble.md) |
| `ESP3DUsbSerialClient` | Seriale USB OTG | [usb_serial.md](usb_serial.md) |
| `ESP3DSocketClient` | WiFi TCP | [socket_server.md](socket_server.md) |
| `ESP3DSocketServer` | WiFi TCP (server) | [socket_server.md](socket_server.md) |
| `ESP3DWebsocketClient` | WebSocket | [websocket_client.md](websocket_client.md) |
| **`ESP3DRenderingClient`** | **Handler GCode locale (in-process)** | **questo file** |

Le regole di esclusione a tempo di build che stabiliscono quali trasporti possono coesistere sono applicate in `cmake/sanity_check.cmake` e documentate in `docs/features/feature_resource_matrix.md` del progetto principale.

---

## Vincoli

- **Nessuna chiamata LVGL all'interno di questo modulo.** Il client di rendering instrada i comandi verso l'handler GCode, non verso il livello dell'interfaccia. Qualsiasi interazione con LVGL derivante deve avvenire all'interno dell'handler GCode, sul core corretto.
- **Nessuna operazione bloccante in `handle()`** oltre all'attesa del semaforo. L'elaborazione pesante appartiene al task dell'handler GCode, non qui.
- **Memoria:** gli oggetti `ESP3DMessage` sono allocati nell'heap. Mantieni i payload entro il limite RX di 4 096 byte. Nelle build con risorse limitate (modalità Bluetooth, ~10 KB di heap libero) la pressione sulle allocazioni è massima. Vedi `docs/guides/esp32_memory_constraints.md` del progetto principale.
- **Un singolo messaggio per tick** limita il carico per progetto. Non modificare questo comportamento senza rivalutare le tempistiche del task in tutti i trasporti attivi.
