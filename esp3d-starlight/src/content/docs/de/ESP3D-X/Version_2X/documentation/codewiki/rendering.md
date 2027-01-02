---
title: "Rendering-Modul — Entwicklerdokumentation"
---

# Rendering-Modul — Entwicklerdokumentation

> **Umfang:** `main/modules/rendering/` — interner Message-Bus-Sink, der Befehle an den CNC-GCode-Handler weiterleitet
> **Zuletzt aktualisiert:** 2026-09-03

---

## Übersicht

Das Rendering-Modul ist ein interner **Transports-Client**, der den Message-Bus der Firmware mit dem aktiven CNC-GCode-Handler verbindet. Er folgt demselben `ESP3DClient`-Vertrag wie jeder andere Übertragungskanal (seriell, BT, Socket, WebSocket), leitet die Daten jedoch nicht an ein externes Gerät weiter, sondern stellt die Befehle lokal an `esp3dGcodeHandler` zu.

Er ist der letzte Zustellpunkt für Befehle, die direkt auf dem CNC-Handbediengerät ausgeführt werden müssen — Bildschirmaktualisierungen, die durch GCode-Antworten ausgelöst werden, Ergebnisse der Statusabfrage und ähnliche lokal weitergeleitete Vorgänge.

---

## Position in der Architektur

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

Der Rendering-Client befindet sich in der Schicht **Communication Transports** zusammen mit den anderen `ESP3DClient`-Implementierungen. Anders als diese hat er keinen physischen oder Netzwerk-Endpunkt — er ist ein reiner In-Process-Sink.

---

## Dateistruktur

```
main/modules/rendering/
├── esp3d_rendering_client.h    — class declaration, global extern
└── esp3d_rendering_client.cpp  — implementation, FreeRTOS task entry
```

---

## Kernkomponenten

### Klasse `ESP3DRenderingClient`

**Datei:** `main/modules/rendering/esp3d_rendering_client.h`

Erbt von `ESP3DClient` (siehe [esp3d_core.md](esp3d_core.md), `main/core/includes/esp3d_client.h`), das die Primitive für die RX/TX-Nachrichtenwarteschlange und die Registrierung des Mutex bereitstellt.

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

Eine einzige globale Instanz `renderingClient` ist in der `.cpp`-Datei definiert. Der Rest der Firmware leitet die Befehle an sie weiter, indem `renderingClient.process(msg)` aufgerufen wird.

---

### Task `esp3d_rendering_rx_task`

**Datei:** `main/modules/rendering/esp3d_rendering_client.cpp`

Der von `begin()` erstellte Einstiegspunkt des FreeRTOS-Tasks. Er läuft endlos in einem festen Intervall von 10 ms und ruft bei jedem Tick `renderingClient.handle()` auf.

```c
static void esp3d_rendering_rx_task(void *pvParameter) {
    while (1) {
        esp3d_hal::wait(10);
        renderingClient.handle();
    }
    vTaskDelete(NULL);  // never reached
}
```

Die Task-Parameter stammen aus `tasks_def.h`:

| Konstante | Rolle |
|---|---|
| `ESP3D_RENDERING_RX_TASK_SIZE` | Stapelgröße (Bytes) |
| `ESP3D_RENDERING_TASK_PRIORITY` | FreeRTOS-Priorität |
| `ESP3D_RENDERING_TASK_CORE` | CPU-Kern-Zuordnung (0 oder 1) |

> **LVGL-Einschränkung:** LVGL läuft ausschließlich auf Core 1. Vergewissern Sie sich, dass `ESP3D_RENDERING_TASK_CORE` diesen Task nicht auf Core 1 bindet, es sei denn, dies ist ausdrücklich mit dem LVGL-Task-Scheduler abgestimmt. Siehe [screen_base_infrastructure.md](screen_base_infrastructure.md).

---

## Lebenszyklus

### `begin()`

1. Ruft `end()` auf — garantiert auch bei erneutem Aufruf einen sauberen Zustand.
2. Ruft `setRxMaxSize(4096)` auf — begrenzt jede RX-Nachricht auf 4 096 Bytes.
3. Initialisiert `_rx_mutex` (POSIX `pthread_mutex_t`) und registriert es in der Basisklasse über `setRxMutex()`.
4. Erstellt `_xGuiSemaphore` (FreeRTOS-Mutex-Semaphore) — serialisiert die Befehlsweiterleitung in `handle()`.
5. Setzt `_started = true`.
6. Erstellt `esp3d_rendering_rx_task` über `esp3d_task_create_pinned()`.
7. Ruft `flush()` auf (No-op).

Gibt `true` zurück bei Erfolg. Gibt `false` zurück und setzt `_started = false`, wenn das Erstellen des Mutex oder des Tasks fehlschlägt.

### `end()`

1. Wenn gestartet: ruft `flush()` auf (No-op), löscht `_started`, leert die RX-Warteschlange mit `clearRxQueue()`, wartet 1 000 ms, bis laufende Vorgänge abgeschlossen sind, und zerstört anschließend `_rx_mutex`.
2. Löscht den FreeRTOS-Task-Handle über `vTaskDelete()`, falls er gesetzt ist.

### `flush()`

Veraltet. Derzeit eine No-op-Funktion. Bleibt erhalten, um den von anderen Transports verwendeten `ESP3DClient`-Schnittstellenvertrag zu erfüllen.

---

## Nachrichtenfluss

### `process(ESP3DMessage* msg)` — eingehende Zustellung

Wird von `ESP3DCommands` oder einem anderen Client aufgerufen, um einen Befehl an den Rendering-Client zu übergeben.

1. **Normaler Pfad:** `addRxData(msg)` reiht die Nachricht in die Warteschlange ein. Fertig.
2. **Wiederherstellung bei voller Warteschlange:** Wenn `addRxData` fehlschlägt, `_started` true ist und die Warteschlange nicht leer ist, entnimmt die Methode die alten Nachrichten und leitet sie sofort weiter (`esp3dGcodeHandler.processCommand()` + `deleteMsg()`), bis genügend Bytes frei sind; danach wird `addRxData` erneut versucht.
3. **Fehlerfall:** Schlägt die Wiederherstellung fehl oder ist der Client nicht gestartet, wird die Nachricht mit `deleteMsg()` gelöscht und ein Fehler über `esp3d_log_e` protokolliert.

Diese Wiederherstellungsstrategie priorisiert die Zustellung der neuen Nachricht gegenüber dem Erhalt des Gegendrucks, was zum Echtzeit-Befehlsmodell des CNC-Handbediengeräts passt.

### `handle()` — Weiterleitung (aus dem Task aufgerufen, alle 10 ms)

1. Gibt sofort zurück, wenn `_started` false ist oder die RX-Warteschlange leer ist.
2. Holt `_xGuiSemaphore` (blockierend, `portMAX_DELAY`).
3. Entnimmt eine Nachricht aus der Warteschlange mit `popRx()`.
4. Ruft `esp3dGcodeHandler.processCommand((char*)msg->data)` auf.
5. Gibt die Nachricht mit `deleteMsg(msg)` frei.
6. Gibt `_xGuiSemaphore` wieder frei.

**Eine Nachricht pro Tick** ist absichtlich so. Es begrenzt das CPU-Budget pro Tick und verhindert, dass die Befehlsverarbeitung andere Tasks verhungern lässt. Verarbeiten Sie nicht mehrere Nachrichten gebündelt pro `handle()`-Aufruf, ohne das Task-Prioritätsbudget neu zu bewerten.

---

## Threadsicherheit

Zwei getrennte Lock-Primitive werden für unterschiedliche Bereiche verwendet:

| Primitive | Schützt | Anmerkungen |
|---|---|---|
| `pthread_mutex_t _rx_mutex` | Einfügen/Entnehmen in der RX-Warteschlange | In der Basisklasse `ESP3DClient` über `setRxMutex()` registriert |
| `SemaphoreHandle_t _xGuiSemaphore` | Aufruf von `esp3dGcodeHandler.processCommand()` in `handle()` | Verhindert einen wiederintretenden Aufruf der Weiterleitung |

Das Semaphore wird immer *nachdem* eine Nachricht aus der (mutex-geschützten) Warteschlange entnommen wurde geholt, damit die beiden Primitive nicht in einen Deadlock geraten — der RX-Mutex wird freigegeben, bevor das Semaphore abgeholt wird.

---

## Abhängigkeiten

| Abhängigkeit | Symbol | Definiert in |
|---|---|---|
| `ESP3DClient` (Basisklasse) | `addRxData`, `popRx`, `getRxMsgsCount`, `setRxMaxSize`, `setRxMutex`, `clearRxQueue`, `deleteMsg` | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_client.h` |
| `esp3dGcodeHandler` | `processCommand(char*)` | [cnc_fluidnc.md](cnc_fluidnc.md) / [cnc_grbl.md](cnc_grbl.md) / [cnc_grblhal.md](cnc_grblhal.md) — `main/target/cnc/*/esp3d_gcode_handler_service.h` |
| `esp3d_hal::wait()` | 10-ms-Task-Verzögerung | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_hal.h` |
| `esp3d_task_create_pinned` | Helfer zum Erstellen eines auf einen Kern gepinnten Tasks | `esp3d_task_create.h` |
| `ESP3DCommands` | Leitet Nachrichten an diesen Client weiter | [esp3d_commands.md](esp3d_commands.md) — `main/core/includes/esp3d_commands.h` |
| `esp3d_log` / `esp3d_log_e` / `esp3d_log_w` | Strukturierte Logging-Makros | [esp3d_log.md](esp3d_log.md) — `components/esp3d_log/` |
| FreeRTOS | `TaskHandle_t`, `xSemaphoreCreateMutex`, `xSemaphoreTake`, `xSemaphoreGive`, `vTaskDelete` | ESP-IDF |
| `pthread_mutex_t` | POSIX-Mutex für die RX-Warteschlange | ESP-IDF-POSIX-Schicht |

---

## Beziehung zu anderen Transports

Alle Transports implementieren `ESP3DClient`. Der Rendering-Client ist der einzige ohne externen Endpunkt:

| Transport | Externer Endpunkt | Doku |
|---|---|---|
| `ESP3DSerialClient` | UART | [serial_client.md](serial_client.md) |
| `ESP3DBTSerialClient` | Bluetooth SPP | [bluetooth_serial.md](bluetooth_serial.md) |
| `ESP3DBTBleClient` | Bluetooth BLE GATT | [bluetooth_ble.md](bluetooth_ble.md) |
| `ESP3DUsbSerialClient` | USB-OTG-seriell | [usb_serial.md](usb_serial.md) |
| `ESP3DSocketClient` | WiFi TCP | [socket_server.md](socket_server.md) |
| `ESP3DSocketServer` | WiFi TCP (Server) | [socket_server.md](socket_server.md) |
| `ESP3DWebsocketClient` | WebSocket | [websocket_client.md](websocket_client.md) |
| **`ESP3DRenderingClient`** | **Lokaler GCode-Handler (In-Process)** | **diese Datei** |

Die Ausschlussregeln zur Build-Zeit, die festlegen, welche Transports koexistieren können, werden in `cmake/sanity_check.cmake` durchgesetzt und im Hauptprojekt in `docs/features/feature_resource_matrix.md` dokumentiert.

---

## Einschränkungen

- **Keine LVGL-Aufrufe in diesem Modul.** Der Rendering-Client leitet an den GCode-Handler weiter, nicht an die UI-Schicht. Jede daraus resultierende LVGL-Interaktion muss im GCode-Handler auf dem richtigen Kern erfolgen.
- **Keine blockierenden Vorgänge in `handle()`** außer dem Warten auf das Semaphore. Aufwendige Verarbeitung gehört in den Task des GCode-Handlers, nicht hierher.
- **Speicher:** `ESP3DMessage`-Objekte werden im Heap alloziert. Halten Sie die Payloads innerhalb des RX-Limits von 4 096 Bytes. Bei eingeschränkten Builds (Bluetooth-Modus, ~10 KB freier Heap) ist der Allokationsdruck am höchsten. Siehe `docs/guides/esp32_memory_constraints.md` im Hauptprojekt.
- **Eine Nachricht pro Tick** ist eine designbedingte Lastbegrenzung. Ändern Sie das nicht, ohne das Task-Timing aller aktiven Transports neu zu bewerten.
