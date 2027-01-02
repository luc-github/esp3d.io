---
title: "Leitfaden für Lua-Scripting"
---

> Funktion verfügbar, wenn die Firmware mit `LUA_INTERPRETER_SERVICE=ON` kompiliert wird

---

## Was ist Lua-Scripting?

Das CNC-Handbediengerät kann Lua-5.4-Skripte ausführen, die auf seinem Flash-Dateisystem oder auf der SD-Karte gespeichert sind. Skripte können:

- GCode- oder ESP3D-Befehle an die CNC-Maschine senden (`print`)
- Antworten der Maschine lesen (`available`, `readData`)
- GPIO-Pins steuern (Tastenerkennung, LED, Relais)
- Warten, in Schleifen laufen und auf Hardware-Ereignisse reagieren

Skripte laufen in einem Hintergrund-Task — sie **blockieren nicht** die Benutzeroberfläche des Handbediengeräts oder die Kommunikation.

---

## Aktivieren der Funktion

In `CMakeLists.txt`:

```cmake
OPTION(LUA_INTERPRETER_SERVICE "Lua 5.4 interpreter service" ON)
```

Oder über den Build-Manager für die Variante `8mb_wifi_fluidnc` (standardmäßig bereits aktiviert).

Prüfen Sie die Ausgabe von `[ESP420]` — suchen Sie die Zeile `lua:`.

---

## Speicherort und Benennung von Skripten

| Pfad | Dateisystem |
|------|------------|
| `/fs/script.lua` | Flash (LittleFS) |
| `/sd/script.lua` | SD-Karte |

Laden Sie Skripte über den WebUI-Dateimanager oder WebDAV auf den Flash-Speicher hoch. SD-Skripte können direkt auf die Karte geschrieben werden.

**Größenbegrenzung:** 2 048 Bytes pro Skriptdatei.

---

## Ein Skript ausführen

Senden Sie den Befehl von einem beliebigen verbundenen Client (serielles Terminal, WebUI-Konsole, Makro):

```
[ESP300]/fs/myscript.lua
```

Es kann immer nur **ein Skript gleichzeitig laufen**. Startet man ein zweites, während eines aktiv ist, wird ein Fehler zurückgegeben.

---

## Steuerung eines laufenden Skripts

```
[ESP301]                  → query current status
[ESP301]action=PAUSE      → pause at the next safe point
[ESP301]action=RESUME     → resume from pause
[ESP301]action=ABORT      → stop immediately
```

**Statusantwort (Klartext):**
```
Status: running Script: /fs/myscript.lua Duration: 00:01:23
Status: paused  Script: /fs/myscript.lua Duration: 00:00:45
Status: idle
Status: error   Error: attempt to call nil value
```

**Statusantwort (JSON):**
```
[ESP301]json
{"status":"running","script":"/fs/myscript.lua","duration":"00:01:23"}
{"status":"idle"}
{"status":"error","error":"attempt to call nil value"}
```

---

## Autostart

Um ein Skript bei jedem Start automatisch auszuführen, definieren Sie es in `customizations/lua/customizations.h`:

```c
#define ESP3D_LUA_AUTOSTART_SCRIPT "/fs/init.lua"
```

Das Skript startet, nachdem der Interpreter initialisiert wurde. Es blockiert die Startsequenz nicht.

---

## Lua-API-Referenz

### `print(str)`

Sendet eine Zeichenkette als Befehl an die CNC-Maschine (entspricht der Eingabe auf der seriellen Schnittstelle).

```lua
print("G0 X0 Y0\n")       -- move to origin
print("[ESP444]\n")        -- restart ESP3D
```

Beenden Sie die Zeichenkette immer mit `\n` — die CNC erwartet einen Zeilenumbruch, um den Befehl zu verarbeiten.

---

### `available() → int`

Gibt die Anzahl der CNC-Antwortnachrichten zurück, die noch gelesen werden müssen.

```lua
if available() > 0 then
    local msg = readData()
end
```

---

### `readData() → string | nil`

Liest die nächste CNC-Antwortnachricht. Gibt `nil` zurück, wenn die Warteschlange leer ist.

```lua
local response = readData()
if response then
    print("echo:" .. response .. "\n")
end
```

**Hinweis:** Eingehende Nachrichten werden auf 128 Bytes gekürzt.

---

### `delay(ms)`

Pausiert das Skript für `ms` Millisekunden. Prüft während des Wartens den Pause-/Abbruch-Status — kann in Schleifen verwendet werden.

```lua
delay(500)   -- wait 500 ms
```

---

### `yield()`

Gibt die Kontrolle an den FreeRTOS-Scheduler ab. Rufen Sie dies in Schleifen ohne Wartezeit auf, damit der Watchdog nicht ausgelöst wird.

```lua
while true do
    -- do something fast
    yield()
end
```

---

### `millis() → int`

Gibt die seit dem Start verstrichenen Millisekunden zurück.

```lua
local start = millis()
while millis() - start < 5000 do
    yield()
end
```

---

### `pinMode(pin, mode)`

Konfiguriert einen GPIO-Pin.

| Moduskonstante | Wirkung |
|---------------|--------|
| `INPUT` | Floatender Eingang |
| `INPUT_PULLUP` | Eingang mit internem Pull-up |
| `INPUT_PULLDOWN` | Eingang mit internem Pull-down |
| `OUTPUT` | Ausgang |

```lua
pinMode(0, INPUT_PULLUP)   -- boot button on most ESP32 boards
pinMode(2, OUTPUT)         -- built-in LED
```

---

### `digitalWrite(pin, val)`

Legt einen GPIO-Ausgangspegel fest. Verwenden Sie `HIGH` (1) oder `LOW` (0).

```lua
digitalWrite(2, HIGH)     -- LED on
delay(500)
digitalWrite(2, LOW)      -- LED off
```

---

### `digitalRead(pin) → int`

Liest einen GPIO-Eingangspegel. Gibt `HIGH` (1) oder `LOW` (0) zurück.

```lua
local state = digitalRead(0)
if state == LOW then
    print("Button pressed\n")
end
```

---

### Verfügbare Standard-Lua-Module

`string`, `table`, `math`, `utf8` — alle Standardfunktionen dieser Module funktionieren normal.

`io`, `os`, `package`, `debug`, `coroutine` — **nicht verfügbar** (aus Sicherheits- und Speichergründen ausgeschlossen).

---

## Einschränkungen für Skripte

| Grenzwert | Wert |
|-------|-------|
| Maximale Dateigröße | 2 048 Bytes |
| Gleichzeitige Skripte | 1 |
| Task-Stack | 8 192 Bytes |
| Eingangs-Warteschlange (CNC → Skript) | 10 Nachrichten, max. 128 B je Nachricht |
| `analogRead` / `analogWrite` | In dieser Version nicht implementiert |

---

## Beispiele

### CNC-Antworten spiegeln

Liest alle Antworten von der CNC und sendet sie mit dem Präfix `echo:` zurück.

```lua
while true do
    if available() > 0 then
        local msg = readData()
        if msg then
            print("echo:" .. msg .. "\n")
        end
    end
    yield()
end
```

---

### Taste → GCode-Befehl

Überwacht GPIO 0 (BOOT-Taste) und sendet einen GCode-Befehl, wenn die Taste gedrückt wird. Entprellzeit 1 Sekunde.

```lua
local pin = 0
local last = millis()

pinMode(pin, INPUT_PULLUP)

while true do
    if digitalRead(pin) == LOW then
        if millis() - last > 1000 then
            last = millis()
            print("G0 X0 Y0 Z0\n")   -- go to home position
        end
    end
    delay(50)
end
```

---

### LED blinken lassen

```lua
pinMode(2, OUTPUT)

while true do
    digitalWrite(2, HIGH)
    delay(500)
    digitalWrite(2, LOW)
    delay(500)
end
```

---

### Befehl senden und auf Bestätigung warten

```lua
print("G28\n")   -- home all axes

local timeout = millis() + 30000   -- 30 second timeout

while millis() < timeout do
    if available() > 0 then
        local msg = readData()
        if msg and string.find(msg, "ok") then
            print("Homing complete\n")
            break
        end
    end
    delay(100)
end
```

---

## Fehlerbehebung

| Symptom | Ursache | Lösung |
|---------|-------|-----|
| `[ESP300]` gibt "A script is already running" zurück | Vorheriges Skript ist noch aktiv | Senden Sie zuerst `[ESP301]action=ABORT` |
| `[ESP300]` gibt "Script too large" zurück | Datei ist größer als 2 048 B | In kleinere Skripte aufteilen oder Größe reduzieren |
| `[ESP300]` gibt "File not found" zurück | Falscher Pfad oder falsches Dateisystem | Pfadpräfix prüfen (`/fs/` oder `/sd/`) |
| Skript reagiert nicht mehr | Endlosschleife ohne `yield()` oder `delay()` | `yield()` in Schleifen ohne Wartezeit einfügen |
| `readData()` gibt immer nil zurück | `dispatch()` nicht eingebunden oder die CNC sendet keine Antworten | CNC-Verbindung und Skript-Timing prüfen |
