---
title: "Lua Scripting Guide"
---

> Feature available when firmware is built with `LUA_INTERPRETER_SERVICE=ON`

---

## What is Lua scripting?

The pendant can run Lua 5.4 scripts stored on its flash filesystem or SD card. Scripts can:

- Send GCode or ESP3D commands to the CNC machine (`print`)
- Read responses from the machine (`available`, `readData`)
- Control GPIO pins (button detection, LED, relay)
- Wait, loop, and react to hardware events

Scripts run in a background task — they **do not block** the pendant UI or communication.

---

## Enabling the feature

In `CMakeLists.txt`:

```cmake
OPTION(LUA_INTERPRETER_SERVICE "Lua 5.4 interpreter service" ON)
```

Or via the build manager for the `8mb_wifi_fluidnc` variant (already enabled by default).

Check `[ESP420]` output — look for the `lua:` line.

---

## Script location and naming

| Path | Filesystem |
|------|------------|
| `/fs/script.lua` | Flash (LittleFS) |
| `/sd/script.lua` | SD card |

Upload scripts to the flash using the WebUI file manager or WebDAV. SD scripts can be written directly to the card.

**Size limit:** 2 048 bytes per script file.

---

## Running a script

Send from any connected client (serial terminal, WebUI console, macro):

```
[ESP300]/fs/myscript.lua
```

Only **one script can run at a time**. Starting a second one while one is active returns an error.

---

## Controlling a running script

```
[ESP301]                  → query current status
[ESP301]action=PAUSE      → pause at the next safe point
[ESP301]action=RESUME     → resume from pause
[ESP301]action=ABORT      → stop immediately
```

**Status response (plain text):**
```
Status: running Script: /fs/myscript.lua Duration: 00:01:23
Status: paused  Script: /fs/myscript.lua Duration: 00:00:45
Status: idle
Status: error   Error: attempt to call nil value
```

**Status response (JSON):**
```
[ESP301]json
{"status":"running","script":"/fs/myscript.lua","duration":"00:01:23"}
{"status":"idle"}
{"status":"error","error":"attempt to call nil value"}
```

---

## Autostart

To run a script automatically at every boot, define in `customizations/lua/customizations.h`:

```c
#define ESP3D_LUA_AUTOSTART_SCRIPT "/fs/init.lua"
```

The script starts after the interpreter initializes. It does not block the startup sequence.

---

## Lua API reference

### `print(str)`

Sends a string as a command to the CNC machine (same as typing it on the serial port).

```lua
print("G0 X0 Y0\n")       -- move to origin
print("[ESP444]\n")        -- restart ESP3D
```

Always end the string with `\n` — the CNC expects a newline to process the command.

---

### `available() → int`

Returns the number of CNC response messages waiting to be read.

```lua
if available() > 0 then
    local msg = readData()
end
```

---

### `readData() → string | nil`

Reads the next CNC response message. Returns `nil` if the queue is empty.

```lua
local response = readData()
if response then
    print("echo:" .. response .. "\n")
end
```

**Note:** incoming messages are truncated to 128 bytes.

---

### `delay(ms)`

Pauses the script for `ms` milliseconds. Checks pause/abort state during the wait — safe to use in loops.

```lua
delay(500)   -- wait 500 ms
```

---

### `yield()`

Yields to the FreeRTOS scheduler. Call this in tight loops that do not sleep, to prevent the watchdog from triggering.

```lua
while true do
    -- do something fast
    yield()
end
```

---

### `millis() → int`

Returns milliseconds elapsed since boot.

```lua
local start = millis()
while millis() - start < 5000 do
    yield()
end
```

---

### `pinMode(pin, mode)`

Configures a GPIO pin.

| Mode constant | Effect |
|---------------|--------|
| `INPUT` | Floating input |
| `INPUT_PULLUP` | Input with internal pull-up |
| `INPUT_PULLDOWN` | Input with internal pull-down |
| `OUTPUT` | Output |

```lua
pinMode(0, INPUT_PULLUP)   -- boot button on most ESP32 boards
pinMode(2, OUTPUT)         -- built-in LED
```

---

### `digitalWrite(pin, val)`

Sets a GPIO output level. Use `HIGH` (1) or `LOW` (0).

```lua
digitalWrite(2, HIGH)     -- LED on
delay(500)
digitalWrite(2, LOW)      -- LED off
```

---

### `digitalRead(pin) → int`

Reads a GPIO input level. Returns `HIGH` (1) or `LOW` (0).

```lua
local state = digitalRead(0)
if state == LOW then
    print("Button pressed\n")
end
```

---

### Standard Lua modules available

`string`, `table`, `math`, `utf8` — all standard functions from these modules work normally.

`io`, `os`, `package`, `debug`, `coroutine` — **not available** (excluded for security and memory).

---

## Script constraints

| Limit | Value |
|-------|-------|
| Max file size | 2 048 bytes |
| Concurrent scripts | 1 |
| Task stack | 8 192 bytes |
| Input queue (CNC → script) | 10 messages, max 128 B each |
| `analogRead` / `analogWrite` | Not implemented in this version |

---

## Examples

### Echo CNC responses

Reads all responses from the CNC and sends them back prefixed with `echo:`.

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

### Button → GCode command

Monitors GPIO 0 (BOOT button) and sends a GCode command when pressed. Debounced to 1 second.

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

### LED blink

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

### Send a command and wait for acknowledgement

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

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `[ESP300]` returns "A script is already running" | Previous script still active | Send `[ESP301]action=ABORT` first |
| `[ESP300]` returns "Script too large" | File exceeds 2 048 B | Split into smaller scripts or reduce size |
| `[ESP300]` returns "File not found" | Wrong path or wrong filesystem | Check path prefix (`/fs/` or `/sd/`) |
| Script stops responding | Infinite loop without `yield()` or `delay()` | Add `yield()` in tight loops |
| `readData()` always returns nil | `dispatch()` not wired, or CNC not sending responses | Check CNC connection and script timing |
