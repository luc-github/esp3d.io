---
title: "ESP3DValues — Beobachtbarer Zustands-Bus"
---

# ESP3DValues — Beobachtbarer Zustands-Bus

`ESP3DValues` ist das zentrale reaktive Zustandsystem für die ESP3D-TFT-Firmware.  
Es implementiert ein **Publish-Subscribe-Pattern (Pub/Sub)**, das Datenproduzenten der CNC-Firmware (Transporte, GCode-Handler) von UI-Konsumenten (Ansichten, Komponenten) entkoppelt — ohne Polling, mit vollständiger Thread-Sicherheit und einem Speicherbedarf, der auf den begrenzten Heap des ESP32 ausgelegt ist.

---

## Inhaltsverzeichnis

1. [Zweck](#1-zweck)
2. [Architekturübersicht](#2-architekturübersicht)
3. [Datenstrukturen](#3-datenstrukturen)
4. [Speicherlayout](#4-speicherlayout)
5. [Wertekatalog](#5-wertekatalog)
6. [Lebenszyklus](#6-lebenszyklus)
7. [Kernoperationen](#7-kernoperationen)
8. [Aktualisierungsablauf](#8-aktualisierungsablauf)
9. [Registrierungsmodell](#9-registrierungsmodell)
10. [Thread-Sicherheitsmodell](#10-threadsicherheitsmodell)
11. [Integrationsübersicht der Komponenten](#11-integrationsübersicht-der-komponenten)
12. [Konfigurationskonstanten](#12-konfigurationskonstanten)
13. [Verwandte Dokumentation](#13-verwandte-dokumentation)

---

## 1. Zweck

`ESP3DValues` löst ein konkretes Problem: **wie schnell wechselnde Zustände der CNC-Maschine (Positionen, Geschwindigkeiten, Status) von Hintergrund-Transportaufgaben an die LVGL-UI-Aufgabe weitergegeben werden, ohne Polling, ohne Race Conditions und ohne den Heap des ESP32 zu erschöpfen.**

Zentrale Design-Grundsätze:

- **Event-gesteuert** — keine Aufgabe pollt einen Wert; alle Aktualisierungen laufen über `set_value()` → `handle()` → Callback
- **LVGL-sicher** — alle Callbacks der registrierten Empfänger werden ausschließlich aus der LVGL-Aufgabe (Core 1) ausgelöst, sodass Widgets direkt aktualisiert werden können, ohne zusätzliche Synchronisierung
- **Speicharsparend** — Definitionen liegen im Flash-Speicher (RODATA), Laufzeitpuffer sind ein zusammenhängender Heap-Block, Registrierungen verwenden einen flachen Pool mit Funktionspointern anstelle von `std::function`
- **Deadlock-frei** — Callbacks werden stets _nach_ der Freigabe des internen Mutex aufgerufen, sodass ein wiederaufrufendes `set_value()` oder `unsubscribe()` innerhalb eines Callbacks keinen Deadlock auslösen kann

---

## 2. Architekturübersicht

```mermaid
graph TB
    subgraph Producers["Erzeuger (Hintergrundaufgaben)"]
        GH["GCode-Handler\n(target/cnc/*)"]
        NET["Netzwerk / Transport\n(Seriell, BT, Socket, WS)"]
        UPD["Update-Service"]
    end

    subgraph ValuesModule["ESP3DValues-Modul\n(main/modules/values/)"]
        SV["set_value()\nWarteschlange aktualisieren"]
        Q["Update-Warteschlange\n(zirkulär, 30 Slots)"]
        RT["Laufzeit-Pufferpool\n(DRAM - ein malloc)"]
        DEF["Statische Definitionen\n(Flash / RODATA)"]
        SUB["Empfänger-Pool\n(48 Slots, verkettete Listen)"]
        H["handle()\nDequeue → Benachrichtigung"]
    end

    subgraph Consumers["Verbraucher (LVGL-Task - Kern 1)"]
        UI["UI-Ansichten und Komponenten"]
        AM["Aktivitätsmonitor"]
    end

    GH -->|set_value| SV
    NET -->|set_value| SV
    UPD -->|set_value| SV
    SV --> Q
    DEF -.->|legt Größe & Initialisierung fest| RT
    Q -->|dequeue| H
    H -->|write| RT
    H -->|Snapshot-Callbacks| SUB
    H -->|Callbacks aufrufen| UI
    H -->|Callbacks aufrufen| AM
    RT -.->|get_value| UI
```

## 3. Datenstrukturen

### `ESP3DValuesDefinition` (Flash / RODATA)

Beschreibung jedes Wertes zur Compile-Zeit. Gespeichert als `const`-Array in Flash — wird nie nach DRAM kopiert.

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Eindeutige Kennung für diesen Wert |
| `type` | `ESP3DValuesType` | Datentyp (`byte_t`, `integer_t`, `string_t`, `float_t`) |
| `size` | `size_t` | Maximale Byte-Länge des Wertstrings (ohne Nullterminator) |
| `initial_value` | `const char*` | Zeiger auf ein String-Literal in Flash, das bei der Initialisierung und in `clear()` verwendet wird |

### `ESP3DValueRuntime` (DRAM)

Laufzeitstatus pro Wert. Der `value`-Zeiger zeigt in die einzelne `_buffer_pool`-Zuweisung — kein `malloc` pro Wert.

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| `value` | `char*` | Zeiger in den Puffer-Pool; immer NUL-terminiert |

### `ESP3DValuesUpdate` (DRAM — Warteschlange)

Ein Slot in der ringförmigen Update-Warteschlange. Es existieren höchstens 30 Einträge gleichzeitig.

| Feld | Typ | Beschreibung |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | Welcher Wert wird aktualisiert |
| `value[128]` | `char[]` | Der neue Wertstring (max. `MAX_VALUE_LENGTH`) |
| `action` | `ESP3DValuesCbAction` | `Add`, `Delete`, `Clear` oder `Update` |

### `SubscriptionSlot` (DRAM — Pool)

Ein Eintrag im flachen Pool der Empfänger. Bildet pro Wert eine intrusive einfach verknüpfte Liste.

| Feld | Typ | Größe | Beschreibung |
|-------|------|------|-------------|
| `callback` | `callbackFunctionPtr_t` | 4 B | Roher Funktionszeiger — vermeidet den Overhead von `std::function` |
| `next_slot` | `int8_t` | 1 B | Nächster Slot in der Kette für diesen Wert (`-1` = Ende) |
| `in_use` | `bool` | 1 B | Kennzeichen für die Pool-Zuweisung |
| _(Padding)_ | — | 2 B | Ausrichtung auf insgesamt 8 B |

### Signatur des Callbacks

```c
typedef bool (*callbackFunctionPtr_t)(
    ESP3DValuesIndex    index,   // Which value changed
    const char*         value,   // New value string
    ESP3DValuesCbAction action   // What happened (Update / Add / Delete / Clear)
);
```

---

## 4. Speicherlayout

```mermaid
block-beta
    columns 2
    block:flash["Flash / RODATA"]:2
        defs["static_values_definitions[]\nESP3DValuesDefinition × N\n(Index, Typ, Größe, init_val-Ptr)"]
        inits["String-Literale\n'0.000', '?', 'idle', …"]
    end
    block:dram["DRAM - Heap"]:2
        rtarr["_runtime_values[]\nESP3DValueRuntime × N\n(nur char*-Zeiger)"]
        pool["_buffer_pool\nEin malloc - alle Wert-Strings\nzusammenhängend, NUL-terminiert"]
        subpool["_subscriber_pool[]\nSubscriptionSlot × 48"]
        firstsub["_first_subscriber[]\nint8_t × N\n(Kopf der verketteten Liste pro Wert)"]
        queue["_update_queue[]\nESP3DValuesUpdate × 30"]
    end
```

**Pool-Allokation in einem einzigen Block** ist die entscheidende Designentscheidung: Anstatt `malloc` einmal pro Wert aufzurufen, berechnet `initialize()` die benötigte Gesamtpuffergröße (Summe aller `definition.size + 1`), allokiert sie in einem Schritt und verteilt dann die internen Pointer darin. Auf dem ohnehin knappen ESP32-Heap wird so die Heap-Fragmentierung minimiert.

---

## 5. Wertekatalog

Die Werte werden in drei Dateien mit dem **X-Makro-Muster** deklariert. Das Makro `ESP3D_VAL_DEF(name, type, size, init)` wird vor jedem Include neu definiert — als Eintrag in der Enum in `esp3d_values_list.h` und als Zeile der Definitionstabelle in `esp3d_values.cpp` — sodass dieselben `.inc`-Dateien beide Zwecke ohne Duplikation erfüllen.

### 5.1 Kernwerte (`esp3d_values.cpp` — immer vorhanden)

| Index | Typ | Größe | Init | Beschreibung |
|-------|------|------|------|-------------|
| `connection_status` | string | 16 | `"?"` | Zustand der Transportverbindung (`U`/`T`/`C`/`?`/`A`) |
| `server_status` | string | 16 | `"?"` | Erreichbarkeit des CNC-Servers |
| `firmware_status` | string | 128 | `"?"` | Roher Maschinenstatus-String aus der Firmware |
| `orientation` | string | 1 | `"0"` | Bildschirmrotation / Ausrichtung |
| `target_fw_info` | string | 32 | `"?"` | Zusammenfassung der Ziel-Firmware-Version |
| `local_message_history` | string | 128 | `""` | Systemmeldungen des CNC-Handbediengeräts (Warnungen zu Ressourcen/Design) |
| `critical_alert` | string | 128 | `""` | Kritische Warnung, die außerhalb der Benutzeroberfläche ausgelöst wird (Task des Gcode-Hosts): `"<kind>[:<details>]"` (zum Beispiel `overflow:free=… largest=…`) öffnet die kritische Warnung über der aktiven Ansicht; leer = gelöscht. Siehe [firmware_status.md](firmware_status.md#critical-alert-criticalalert) (a14) |

#### Bedingte Kernwerte

| Index | Build-Bedingung | Beschreibung |
|-------|-----------------|-------------|
| `status_bar_label` | `ESP3D_HAS_STATUS_BAR` | In der Statusleiste angezeigte Beschriftung |
| `current_ip` | `ESP3D_WIFI_FEATURE` | Aktuelle WiFi-IP-Adresse |
| `socket_server_status` | `ESP3D_SOCKET_SERVER_FEATURE` | Zustand des Telnet-Servers: `S` Client, `X` keiner, `F` Authentifizierung fehlgeschlagen, `.` gestoppt (Größe 2, Init `.`). Vor a14 in der Index-Enum deklariert, aber in den Definitionen fehlend, sodass jedes `set_value()` fehlschlug |
| `update_progress` | `ESP3D_UPDATE_FEATURE` | OTA/SD-Update-Fortschritt `0`–`100` |
| `update_status` | `ESP3D_UPDATE_FEATURE` | Für Menschen lesbare Statusmeldung zum Update |

### 5.2 CNC-Systemwerte (`esp3d_system_values_defs.inc`)

Gemeinsam genutzt von **allen** CNC-Firmware-Zielen (grbl, grblHAL, FluidNC).

| Gruppe | Indizes | Anmerkungen |
|-------|---------|-------|
| Maschinenposition (MPos) | `position_mx/my/mz/ma/mb/mc` | Aus dem Statusreport |
| Arbeitsposition (WPos) | `position_wx/wy/wz/wa/wb/wc` | Aus dem Statusreport |
| Offset der Arbeitskoordinaten (WCO) | `wco_x/y/z/a/b/c` | Aus dem Statusreport |
| Geschwindigkeiten | `feed_rate`, `spindle_speed`, `rapid_rate` | Echtzeit-Raten |
| Overrides | `feed_override`, `rapid_override`, `spindle_override` | Prozentwerte |
| Maschinenstatus | `pin_states`, `accessory_states`, `homed_state`, `tool_length_ref` | Echtzeit-Zustände der Pins/Zubehörteile |
| Planer-Puffer | `buffer_blocks`, `buffer_bytes` | Verfügbare Planungskapazität |
| Parser-Zustand | `parser_state`, `current_unit` | Modaler Zustand aus `$G`; `current_unit`: `"0"`=mm, `"1"`=in |
| Auftrag | `job_status`, `job_progress`, `job_duration`, `job_filename`, `job_total_lines`, `job_current_line` | Fortschritt des GCode-Streamings |
| Sonstiges | `axis_count`, `axis_names`, `probe_status`, `last_error_status`, `message_history` | Achsenkonfiguration, Probenergebnis, Fehlerverlauf |
| Firmware-Informationen | `fw_version`, `board_name`, `fw_has_sd`, `fw_has_mpg` | Beim Start aus `$I` / der Begrüßungssequenz gefüllt |

### 5.3 Zielspezifische Werte (`esp3d_target_values_defs.inc`)

Jedes Firmware-Ziel stellt seine eigene `.inc`-Datei in `main/target/cnc/<fw>/` bereit.

#### grbl / grblHAL

| Index | Beschreibung |
|-------|-------------|
| `firmware_file_entry` | Aktueller Dateieintrag während der Auflistung der Firmware-Dateien |
| `planner_blocks` | Tiefe des Planer-Puffers (Format unterscheidet sich zwischen grbl und grblHAL) |
| `homing_cycle_x/y/z/a/b/c` | Flag für die Fähigkeit zum Homing-Zyklus pro Achse |
| `homing_single_x/y/z/a/b/c` | Flag für die Unterstützung des Einzachel-Homing pro Achse |

#### FluidNC / none

`main/target/cnc/fluidnc/` und `main/target/none/` stellen ihre eigenen zielspezifischen Werte über denselben `.inc`-Mechanismus bereit.

---

## 6. Lebenszyklus

```mermaid
stateDiagram-v2
    [*] --> Constructed : ESP3DValues() - Mutex-Initialisierung
    Constructed --> Initialized : initialize()
    note right of Initialized
        Reserviert:
          _runtime_values[]
          _buffer_pool (ein malloc-Aufruf)
          _subscriber_pool[]
          _first_subscriber[]
        Setzt alle Werte auf initial_value
    end note
    Initialized --> Running : handle() wird bei jedem LVGL-Tick aufgerufen
    Running --> Running : set_value() / subscribe() / unsubscribe()
    Running --> Cleared : clear() - setzt alle Werte auf initial_value zurück
    Cleared --> Running : setzt normal fort
    Running --> Destroyed : ~ESP3DValues()
    note right of Destroyed
        unsubscribe_all()
        free(_buffer_pool)
        free(_runtime_values)
        free(_subscriber_pool)
        free(_first_subscriber)
        pthread_mutex_destroy()
    end note
    Destroyed --> [*]
```

---

## 7. Kernoperationen

### `initialize()`

Muss einmal vor jeder anderen Methode aufgerufen werden. Reserviert die vier Heap-Blöcke (Array der Runtime-Werte, Puffer-Pool, Empfänger-Pool, Index-Array des ersten Empfängers), initialisiert alle Werte aus den Flash-Definitionen und setzt die Update-Warteschlange zurück.

### `handle()`

Wird im LVGL-Task bei jedem Tick aufgerufen (über `UIManager` / `tft_ui_task`). Er leert die zirkuläre Update-Warteschlange Eintrag für Eintrag. Für jeden Eintrag:

1. Sperrt die Mutex
2. Entnimmt einen `ESP3DValuesUpdate` aus der Warteschlange
3. Schreibt den neuen Wert in den Puffer-Pool (nur wenn er sich vom aktuellen Wert unterscheidet — **Änderungserkennung**; ein unveränderter Wert wird NICHT gemeldet, außer bei Stream-Werten, siehe unten)
4. Erstellt eine Momentaufnahme der Empfänger-Liste in einem lokalen Stack-Array
5. Gibt die Mutex frei
6. Ruft alle gesicherten Callbacks außerhalb der Mutex auf

### `set_value(index, value, action)`

Threadsicher; kann aus jedem FreeRTOS-Task aufgerufen werden. Sperrt die Mutex, prüft, ob derselbe Index bereits einen ausstehenden Eintrag in der Warteschlange hat (falls ja, **ersetzt** ihn an seiner Stelle, statt ihn anzuhängen), und reiht den Eintrag dann ein. Gibt `false` zurück, wenn die Warteschlange voll ist (30 Einträge).

**Folgen für registrierte Callbacks (Fallen):**
- Benachrichtigung nur bei Änderung: Eine Zustandsmaschine, die einen Befehl sendet und dann auf einen Wert wartet, den sie möglicherweise *bereits* hat (z. B. `firmware_status == "IDLE"` nach `?`), erhält den Callback nie. Lesen Sie zuerst den aktuellen Wert mit `get_value(index, buf, size)` (siehe Probe-Ansicht `startProbeSequence()`).
- Zusammenführung: Ein kurzer Zwischenwert (z. B. `RUN` zwischen zwei `IDLE`) kann in der Warteschlange überschrieben werden, bevor `handle()` ausgeführt wird, und daher nie sichtbar werden.

### Stream-Werte (`is_stream_value()`)

Werte, die **pro Firmware-Zeile** genau eine Aktualisierung übertragen (derzeit `firmware_file_entry`, Einträge der SD-Verzeichnisliste), umgehen beide Mechanismen: Sie werden nie mit einem ausstehenden Eintrag der Warteschlange zusammengeführt und werden auch dann benachrichtigt, wenn sie dem vorherigen Wert entsprechen — andernfalls würde bei einer Serie von Verzeichniszeilen nur die letzte bleiben und wiederholte Zeilen gingen verloren.

### Trigger-Werte (`is_trigger_value()`)

Werte, die nur als **Benachrichtigungs-Trigger** verwendet werden (derzeit `message_history` und `local_message_history`: Der Wert ist der Text der letzten Meldung, die registrierten Callbacks lesen den vollständigen Verlauf erneut von dessen Anbieter), umgehen nur die Erkennung von Änderungen: Sie werden auch dann benachrichtigt, wenn sie dem vorherigen Wert entsprechen (die zweimal empfangene gleiche Firmware-Meldung ist dennoch ein neuer Verlaufseintrag, andernfalls würde die Liste in der Firmware-Status-Ansicht nicht aktualisiert), aber sie werden in der Warteschlange weiterhin zusammengeführt (eine Aktualisierung deckt eine beliebige Anzahl neuer Einträge ab).

### `set_value_wait(index, value, max_wait_ms = 500, action)`

Entspricht `set_value()`, wartet aber, wenn die Warteschlange voll ist, in Schritten von 10 ms (1 Tick bei `FREERTOS_HZ=100`) bis zu `max_wait_ms`, damit `handle()` sie leert, anstatt die Aktualisierung zu verwerfen (eine Serie von Verzeichniszeilen bei 115200 Baud, ~3 ms pro Zeile, kann schneller sein als die UI-Schleife, die die Warteschlange höchstens alle ~100 ms leert). Wird von den gcode-Handlern von FluidNC / grblHAL für `firmware_file_entry` verwendet. **Darf nicht aus dem Task aufgerufen werden, der `handle()` ausführt** (UI-Task): Er würde sonst auf sich selbst warten, bis das Timeout abläuft.

### `get_value(index)` _(veraltet — unsicherer Pointer)_

Gibt einen direkten Pointer auf den internen Puffer zurück. Schnell, aber der darauf zeigende Inhalt kann sich gleichzeitig ändern. Sicher nur, wenn es aus dem LVGL-Task aufgerufen wird (demselben Task, der `handle()` ausführt).

### `get_value(index, out_buffer, out_size)` _(sichere Kopie)_

Erwirbt die Mutex, kopiert den aktuellen Wert in den Puffer des Aufrufers und gibt sie dann frei. Bevorzugen Sie diese Variante in jedem Task außer dem LVGL-Task.

### `subscribe(index, callback)` / `unsubscribe(index, callback)`

Beide sind threadsicher. `subscribe` entfernt Duplikate (gibt stillschweigend `true` zurück, wenn der Callback bereits registriert ist). `unsubscribe` durchläuft die verknüpfte Liste für den angegebenen Index und gibt den Pool-Slot frei. `unsubscribe_all()` setzt den gesamten Pool atomar zurück.

---

## 8. Aktualisierungsablauf

```mermaid
sequenceDiagram
    participant T as Transport-Task<br/>(Core 0)
    participant V as ESP3DValues
    participant Q as Update-Warteschlange
    participant L as LVGL-Task<br/>(Core 1)
    participant CB as Bildschirm-Callback

    T->>V: set_value(index, "1.234", Update)
    V->>V: Mutex sperren
    V->>Q: nach doppeltem Index suchen
    alt Duplikat gefunden
        V->>Q: Wert im vorhandenen Eintrag ersetzen
    else kein Duplikat und Warteschlange nicht voll
        V->>Q: neues ESP3DValuesUpdate einreihen
    end
    V->>V: Mutex entsperren

    loop jeder LVGL-Tick
        L->>V: handle()
        V->>V: Mutex sperren
        V->>Q: nächstes Update aus der Warteschlange holen
        V->>V: neuen Wert mit aktuellem Wert vergleichen
        alt Wert hat sich tatsächlich geändert
            V->>V: strncpy in den Pufferpool
            V->>V: Abonnenten-Kette in lokales Array sichern
        end
        V->>V: Mutex entsperren
        alt Wert hat sich tatsächlich geändert
            loop für jeden gesicherten Callback
                V->>CB: callback(index, new_value, action)
                CB->>CB: LVGL-Widget aktualisieren<br/>(sicher - immer im LVGL-Task)
            end
        end
    end
```

---

## 9. Registrierungsmodell

Jeder Wertindex hat eine eigene **intrusive einfach verknüpfte Liste** aus `SubscriptionSlot`-Einträgen, die alle aus einem gemeinsamen flachen Pool von insgesamt 48 Slots stammen.

```mermaid
graph LR
    FS["_first_subscriber[pos_A]\n= Slot 3"]
    FS --> S3["Slot 3\ncb: onPositionUpdate\nnächster: 7"]
    S3 --> S7["Slot 7\ncb: onJogUpdate\nnächster: -1 (Ende)"]

    FS2["_first_subscriber[pos_B]\n= Slot 1"]
    FS2 --> S1["Slot 1\ncb: onStatusUpdate\nnächster: -1 (Ende)"]

    FREE["Freie Slots\nin_use=false\nSlots 0, 2, 4, 5…"]
```

**Registrieren:**

1. Nachschlagen von `pos = get_index_position(index)`
2. Die Kette bei `_first_subscriber[pos]` durchlaufen, um Duplikate zu erkennen
3. `allocate_slot()` — ersten Slot mit `in_use == false` im Pool finden
4. `callback` setzen und am Kopf der verknüpften Liste einfügen

**Deregistrieren:**

1. Die Kette für den angegebenen Index durchlaufen
2. `prev.next_slot` um den gefundenen Slot herum neu verknüpfen
3. `free_slot()` — als unbenutzt markieren, Callback löschen

**Snapshot-before-invoke-Muster** (in `handle()`):
Die Subscriber-Kette wird in ein lokales Array auf dem Stack gesichert, solange der Mutex gehalten wird. Die Callbacks werden erst aufgerufen, nachdem der Mutex freigegeben wurde. Dies verhindert zwei Arten von Fehlern:

- **Deadlock**: ein Callback, das `set_value()` zurück in `ESP3DValues` aufruft, würde denselben nicht-rekursiven Mutex erneut sperren
- **ABA / Invalidierung des Durchlaufs**: ein Callback, das `unsubscribe()` aufruft, während die Kette durchlaufen wird

---

## 10. Threadsicherheitsmodell

```mermaid
graph LR
    T0["Kern 0 Aufgaben\nTransport / GCode-Handler"] -->|"set_value()\nsperrt Mutex"| MTX["pthread_mutex_t\n_mutex"]
    T1["Kern 1 LVGL-Task\nhandle() / get_value sicher"] -->|"handle() / get_value(sicher)\nsperrt Mutex"| MTX
    MTX --> SHARED["Puffer-Pool\nUpdate-Warteschlange\nAbonnenten-Pool"]
```

| Anliegen | Mechanismus |
|---------|-----------|
| Schreib-/Lese-Races der Warteschlange | `pthread_mutex_t` schützt alle Lese-/Schreiboperationen der Warteschlange |
| Schreib-/Lese-Races des Puffers | Mutex wird während `strncpy` in `handle()` gehalten und sicheres `get_value()` |
| Re-Entrancy von Callbacks / Deadlock | Subscriber-Liste wird **unter** dem Mutex gesnapshottet; Callbacks werden **außerhalb** davon ausgelöst |
| ABA auf der Subscriber-Liste beim Benachrichtigen | Snapshot wird vor dem Auslösen der Callbacks erstellt; kein Live-Durchlauf während des Aufrufs |
| Threadsicherheit von LVGL | `handle()` wird nur aus dem LVGL-Task aufgerufen; alle Callbacks laufen daher auf Core 1 |

> ⚠️ **Kritische Regel**: `handle()` ausschließlich aus dem LVGL-Task aufrufen. UI-Widget-Aktualisierungen aus Subscriber-Callbacks sind genau deshalb sicher, weil diese Invariante aufrechterhalten wird. Ein Verstoß führt zu einer Korruption von LVGL.

---

## 11. Integrationsübersicht der Komponenten

### Erzeuger — schreiben Werte über `set_value()`

| Komponente | Quellmodul | Geschriebene Werte |
|-----------|---------------|----------------|
| `ESP3DGCodeHandlerService` | [CNC-Firmware-Integration](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Alle CNC-System- und Zielwerte (Positionen, Status, Overrides, Job-Fortschritt…) |
| `ESP3DSerialClient`, `ESP3DBTSerialClient`, `ESP3DBTBleClient`, `ESP3DSocketClient`, `ESP3DUsbSerialClient` | [Kommunikationstransporte](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `connection_status`, `server_status` |
| `ESP3DNetwork` | [Netzwerk- und Webdienste](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `current_ip`, `connection_status` |
| `ESP3DUpdateService` | Speicher & Konfiguration | `update_progress`, `update_status` |
| `UIManager` | [UI-Framework](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `orientation`, `firmware_status`, `local_message_history` |

### Konsumenten — registrieren über `subscribe()`, reagieren in Callbacks

| Ansicht / Komponente | Registrierte Werte | Zweck |
|--------------------|------------------|---------|
| `status_screen` | Positionen, Overrides, Job-Status, Vorschub/Spindel, Planner-Puffer, Pins, Verbindung | Hauptanzeige des CNC-Status |
| `jog_screen` | Positionen, Verbindung, Pins, Planner-Puffer, Achsanzahl | Jogging-Anzeige und Sicherheitsverriegelung |
| `probe_screen` | Positionen, Verbindung, Firmware-Status, Pins, Sondenstatus, Achsanzahl | Sonden-Workflow |
| `firmware_status_screen` | `firmware_status`, `message_history` | Rohprotokoll der Firmware-Meldungen |
| `connection_status_screen` | `connection_status`, `socket_server_status` | Overlay zur Anzeige von Transport/Server |
| `files_screen` | `firmware_status`, `firmware_file_entry` | Dateiliste aus der Firmware |
| `update_screen` | `update_progress`, `update_status` | Fortschrittsbalken für OTA/SD-Update |
| `main_screen` | `connection_status` | Anzeige der Navigationssperre |
| `information_screen` | `fw_version`, `board_name`, `axis_count`, `axis_names`, alle Systeminformationen | Anzeige von Firmware- und Maschineninformationen |
| `change_tool_screen` | `connection_status`, `firmware_status`, `parser_state` | Zustand des Werkzeugwechsel-Workflows |
| `activity_monitoring` | `server_status` | Verfolgung des Aktivitäts-Timeouts |

### Aufruf durch `handle()`

`handle()` wird von `tft_ui_task` → `UIManager::handle()` bei jedem LVGL-Timer-Tick aufgerufen.  
Siehe [`esp3d_core.md`](esp3d_core.md) für die vollständige UI-Task-Schleife und die Systeminitialisierung.

```mermaid
graph LR
    TICK["FreeRTOS LVGL-Tick"] --> UI["UIManager::handle()"]
    UI --> VAL["esp3dXValues.handle()"]
    VAL --> CB["Bildschirm-Callbacks\nLVGL-Widget-Aktualisierungen"]
```

## 12. Konfigurationskonstanten

Definiert in `main/modules/values/esp3d_values.h`:

| Konstante | Wert | Zweck |
|----------|-------|---------|
| `MAX_TOTAL_SUBSCRIBERS` | `48` | Gesamtzahl der Registrierungsslätze, geteilt über **alle** Werte. Erhöht gegenüber 38 in a14: Budget = permanente Registrierungen (Komponenten für Verbindungs-/Firmware-Status, kritische Warnung, Aktivitätsüberwachung: etwa 6) + die größte Ansicht, die gleichzeitig aktiv ist (CNC-Jog-Ansicht: 33 mit dem WCS-Badge / der Taste). Bei 38 schlugen die Registrierungen der Jog-Ansicht fehl und die Homing-Tasten fehlten. Kosten pro Platz: 8 Bytes Heap + 4 Bytes LVGL-Task-Stack (`handle()`-Snapshot) |
| `MAX_VALUE_LENGTH` | `128` | Maximale Länge der Zeichenkette, die in der Update-Warteschlange gepuffert wird |
| `MAX_UPDATE_QUEUE_SIZE` | `30` | Kapazität der Ring-Warteschlange für ausstehende Updates |
| `INVALID_SLOT_INDEX` | `-1` | Sentinel-Wert: Ende der verketteten Liste / keine Registrierung |

> **Hinweise zur Dimensionierung:**
>
> - Wenn `subscribe()` `false` zurückgibt, erhöhen Sie `MAX_TOTAL_SUBSCRIBERS`.
> - Wenn die Logs "Update queue full" anzeigen, erhöhen Sie `MAX_UPDATE_QUEUE_SIZE`.
> - Beide Konstanten liegen im Bereich von `uint8_t` / `int8_t`; halten Sie sie klein, damit die Einschränkungen bezüglich ESP32-Heap und Struct-Größe eingehalten werden.
> - `MAX_VALUE_LENGTH` (Puffer der Warteschlange) ist unabhängig vom `size` pro Wert in der Definitionstabelle; Werte länger als 128 Bytes werden in der Warteschlange abgeschnitten, auch wenn ihre Definition mehr erlaubt.

---

## 13. Verwandte Dokumentation

| Dokument | Relevanz |
|----------|-----------|
| [`esp3d_core.md`](esp3d_core.md) | Kernplattform, `ESP3DX::begin()`, Systeminitialisierung und LVGL-Task |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Wie Transports `connection_status` und `server_status` setzen |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Wie GCode-Handler Firmware-Antworten parsen und CNC-Werte schreiben |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Zustandsmaschine, die die Wert-Updates während des Job-Streamings steuert |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Wie Ansichten Werte registrieren und auf Callbacks reagieren |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Lebenszyklus des Registrierens/Deregistrierens, gekoppelt an das Erstellen/Zerstören von Ansichten |
| [`esp3d_log.md`](esp3d_log.md) | Logging-Makros (`esp3d_log`, `esp3d_log_e`), die im gesamten Werte-Modul verwendet werden |
