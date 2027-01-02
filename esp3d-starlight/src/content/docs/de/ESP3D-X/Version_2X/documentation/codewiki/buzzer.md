---
title: "Buzzer-Modul (Sound-System)"
---

# Buzzer-Modul (Sound-System)

Das Modul **Buzzer** stellt akustische Rückmeldung für die ESP3D-X-Handbediengerät-Firmware bereit. Seit a14 ist es das **Sound-Modul** (`main/modules/buzzer/`, global `esp3d_sound`): Der Rest der Firmware benennt nur, *was passiert ist* (`ESP3DSoundEvent`), nie aber, wie es klingt. Das Modul löst jedes Ereignis in eine Notenliste auf (kompilierte Standardwerte, `ui_resources`-Blob oder eine benutzerdefinierte `/esp3dsound.ini`), spielt sie mit einem einzigen `esp_timer` ab und steuert die Hardware über eine Backend-Schnittstelle. Der einzige Backend heute ist ein PWM-Ton auf dem LEDC-Buzzer-Treiber; ein Audio-Decoder-Backend kann später hinzugefügt werden, ohne die Aufrufer zu ändern.

Maßgebliche Design-Referenz: [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) (API-Regeln, Engine, Prioritäten, Grenzen, ini-Format, Blob-Layout). Design-Begründung und verbleibende Arbeit: [sound_customization_design.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/sound_customization_design.md).

Wird nur gebaut, wenn `BUZZER_SERVICE` ON ist (`ESP3D_BUZZER_FEATURE`); heute aktiviert nur `pibot_pendant_v1_0` es.

---

## Inhaltsverzeichnis

- [Architekturübersicht](#architekturübersicht)
- [Ebene 1 — Hardware-Treiber](#ebene-1--hardware-treiber)
- [Ebene 2 — Sound-Modul](#ebene-2--sound-modul)
- [Definitionen und Anpassung](#definitionen-und-anpassung)
- [UI-Integration](#ui-integration)
- [Konfiguration auf Board-Ebene](#konfiguration-auf-board-ebene)
- [Factory-App und Buzzer im Bootloader](#buzzer-der-factory-app--des-bootloaders)
- [Build-Konfiguration](#build-konfiguration)
- [Verwandte Module](#verwandte-module)

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Callers["Aufrufer"]
        UI["UI-Makros (esp3d_ui.h)\nESP3D_SELECTION_BEEP …"]
        CMD["[ESP250] playTone()\n[ESP910] / [ESP401] begin()"]
        SET["settings_screen\nenable()"]
    end
    subgraph Module["main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\nEreignisse · Prioritäten · Grenzen\nStummschaltung gestapelt · Aktivierungs-Einstellung"]
        DEF["Definitionen\nkompilierte Standardwerte (esp3d_sound_defaults.h)\noder ui_resources-Blob 'sounds'"]
        TIM["esp_timer einmalig\nNoten-Sequencer (esp_timer-Task, Core 0)"]
        BK["ESP3DSoundBackend\nTon-Backend (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph Driver["hardware/common/drivers/buzzer/"]
        DRV["buzzer.c\nbuzzer_tone_start() / buzzer_tone_stop()\nLEDC PWM"]
    end
    UI --> SND
    CMD --> SND
    SET --> SND
    SND --> DEF
    SND --> TIM --> BK --> DRV
    BSP["board_init()\nbuzzer_configure(&buzzer_cfg)"] --> DRV
```

---

## Ebene 1 — Hardware-Treiber

**Speicherort:** `hardware/common/drivers/buzzer/` (`buzzer.c`, `buzzer.h`, `buzzer_config.h`)

Der Treiber startet und stoppt nur einen PWM-Ton. Sequenzierung und Timing gehören zum Sound-Modul. Das frühere blockierende `buzzer_bip()`, das malloc- und task-basierte `buzzer_play()` sowie `buzzer_tone.h` wurden entfernt.

| Funktion | Beschreibung |
|---|---|
| `esp_err_t buzzer_configure(const buzzer_config_t *config)` | Konfiguriert den LEDC-Timer und den Kanal für den Buzzer-GPIO |
| `esp_err_t buzzer_tone_start(uint16_t freq_hz)` | Startet einen dauerhaften Ton; nicht blockierend, keine Ausgabe bei Erfolg, sicher aus einem `esp_timer`-Callback heraus. `0` schaltet den Buzzer stumm |
| `esp_err_t buzzer_tone_stop(void)` | Schaltet den Buzzer stumm; nicht blockierend, keine Ausgabe bei Erfolg |

`buzzer_config_t`:

| Feld | Bedeutung |
|---|---|
| `output_invert` | Invertiert den GPIO (Buzzer mit aktivem Low-Pegel) |
| `gpio_num` | Buzzer-GPIO |
| `timer_idx` / `channel_idx` | LEDC-Timer / Kanal |
| `freq_hz` | Standard-PWM-Frequenz |
| `resolution_bits` | PWM-Auflösung |
| `duty_percent` | Tastverhältnis des Tons 1–50 % = **Lautstärke** (50 = am lautesten, niedrigere Werte = leiser und geringere Stromaufnahme); 0 (Feld weggelassen) = 50 %, das vorherige Verhalten |

---

## Ebene 2 — Sound-Modul

**Speicherort:** `main/modules/buzzer/`

| Datei | Rolle |
|---|---|
| `esp3d_sound.h` | Öffentliche API: `ESP3DSoundEvent`, `ESP3DSound`, `esp3d_sound` |
| `esp3d_sound.cpp` | Engine: Definitionen, Grenzen, Prioritäten, `esp_timer`-Sequencer, Stummschalt-Stack, `/esp3dsound.ini`-Update |
| `esp3d_sound_defaults.h` | **Generiert** (gitignored) aus `resources/sounds/sounds_default.ini`: fest einkompilierte Standardwerte + Blob-ID |
| `esp3d_sound_backend.h` | Backend-Schnittstelle (intern) |
| `esp3d_sound_backend_tone.cpp` | Ton-Backend (LEDC-Buzzertreiber) |

### Events

`selection`, `forward`, `backward`, `active_item`, `back`, `response_no`, `error`, `lock`, `wakeup`, `success`, `startup`, `unlock` (`ESP3DSoundEvent`, in Speicherreihenfolge — neue Events werden immer angehängt).

### `ESP3DSound`-API

| Methode | Beschreibung |
|---|---|
| `begin()` / `end()` | Start (idempotent, lädt auch den Aktivierungszustand aus den Einstellungen neu) / Stopp |
| `reloadDefinitions()` | Weist jedem Event seinen Slot im gemappten `ui_resources`-Blob zu oder behält den fest einkompilierten Standardwert |
| `enabled(fromSettings)` / `enable(on, toSettings)` | Global ein / aus (Einstellung `esp3d_buzzer_on`) |
| `play(event)` | Nicht blockierend, aus jedem Task, Best-Effort: wird verworfen, wenn deaktiviert oder wenn ein Ton mit höherer Priorität abgespielt wird |
| `playTone(freq_hz, duration_ms)` | Roher Ton für `[ESP250]`: 100–5000 Hz, 1–3000 ms; `ESP_ERR_INVALID_STATE` wenn deaktiviert oder beschäftigt, `ESP_ERR_INVALID_ARG` bei Werten außerhalb des Bereichs |
| `stop()` | Stoppt den aktuellen Ton |
| `muteAndSave()` / `restoreMute()` / `resetMute()` | Zählender Stummschalt-Stack (Werkzeugwechsel, Probe…); berührt die Einstellung nicht |

### Engine

Ein statischer `esp_timer` im One-Shot-Modus steuert die Tonfolgen: kein Task, keine Warteschlange, keine Heap-Allokation zur Abspielzeit. `play()` legt das Event unter einer Spinlock als ausstehend ab und startet den Timer; der Timer-Callback (esp_timer-Task, Core 0) startet / stoppt die Töne über das Backend außerhalb der Spinlock, mit einer Lücke von 10 ms zwischen den Tönen. Die Hardware wird nur aus dem Callback heraus angesprochen, daher gibt es keinen gleichzeitigen LEDC-Zugriff. Der Callback teilt sich den esp_timer-Task mit dem LVGL-Tick-Timer: kein LVGL-Aufruf, kein blockierender Aufruf, keine Ausgabe im normalen Pfad.

**Priorität** — ein neuer Ton verdrängt den aktuellen, wenn seine Priorität ≥ der des aktuellen ist, sonst wird er verworfen: 0 = `forward` / `backward`; 1 = `selection`, `back`, `active_item`, `response_no`; 2 = `error`, `lock`, `unlock`, `wakeup`, `success`, `startup`, roher Ton. Ein Fehler wird niemals von einem Encoder-Klick abgeschnitten, und schnelle Drehungen am Encoder starten den Klick neu, anstatt sie anzuhäufen.

**Grenzen** (zur Abspielzeit angewendet) — maximale Anzahl Töne / Gesamtdauer pro Event-Klasse, von 1 Ton / 40 ms (`forward`, `backward`) bis 16 Töne / 3000 ms (`startup`); Frequenzen außerhalb von 100–5000 Hz werden als Pausen abgespielt. Vollständige Tabelle: [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) "Limits".

---

## Definitionen und Anpassung

Einzelne Quelle der Standardtöne: `resources/sounds/sounds_default.ini`. `generate_resources.py` (mit `tools/build_scripts/sound_defs.py`) leitet daraus sowohl den `sounds`-Blob der `ui_resources`-Partition als auch den fest einkompilierten Fallback-Header ab.

- Früher Boot-Vorgang: `esp3d_sound.begin()` verwendet die fest einkompilierten Standardwerte (Partition noch nicht gemappt).
- `UIManager::initialize()` ruft `reloadDefinitions()` unmittelbar nach `esp3d_resources_init()` auf: Die Events lesen dann den gemappten Blob (keine Kopie); ein fehlender, ungültiger oder älterer Blob (weniger Events) behält die fest einkompilierten Standardwerte bei.

Anpassungspfade (gleiches ini-Format, teilweise Dateien erlaubt):

| Pfad | Wie |
|---|---|
| SD-Karte `/esp3dsound.ini` | Wird beim Booten vom Update-Service angewendet (`ESP3DUpdateType::sounds`): in die aktuellen Definitionen zusammengeführt, Blob neu geschrieben, Datei umbenannt in `.ok` / `.bad`, Neustart. Ein Syntaxfehler verwirft die gesamte Datei |
| Board-Overlay | `boards/<board>/resources/sounds/esp3dsound.ini`, wird zur Build-Zeit zusammengeführt |
| Neuaufbau | `sounds_default.ini` bearbeiten und `ui_resources` neu bauen |
| SD-Kit (`ui_resources_kit`) | Eine `esp3dsound.ini` im Overrides-Ordner wird in die neu gebaute `ui_resources.bin` eingebaut |

Format (ein Abschnitt pro Event, `notes = freq:duration_ms, …`, Notennamen `C3`..`B8` mit optionalem `#`, `0` = Pause, `off` schaltet das Event stumm):

```ini
[error]
notes = 100:200
[forward]
notes = off
```

Benutzerhandbuch: `docs/user documentation/ui_resources_customization.md`; Beispiel: `docs/ui_resources/esp3dsound.ini.example`.

---

## UI-Integration

`main/display/esp3d_ui.h` bildet die UI-Makros auf Ereignisse ab (leer, wenn die Funktion deaktiviert ist): `ESP3D_SELECTION_BEEP` → `selection`, `ESP3D_MOVEMENT_FORWARD_BEEP` / `_BACKWARD_BEEP` → `forward` / `backward`, `ESP3D_ACTIVE_ITEM_BEEP`, `ESP3D_BACK_BEEP`, `ESP3D_RESPONSE_NO_BEEP`, `ESP3D_ERROR_BEEP`, `ESP3D_LOCK_BEEP`, `ESP3D_UNLOCK_BEEP`, `ESP3D_WAKEUP_SOUND`, `ESP3D_SUCCESS_SOUND`, `ESP3D_STARTING_SOUND`; `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` → `muteAndSave()` / `restoreMute()`. Siehe [ui_core.md](ui_core.md) §3.7.

---

## Konfiguration auf Board-Ebene

**Datei:** `boards/pibot_pendant_v1_0/components/bsp/buzzer_def.h`

```c
buzzer_config_t buzzer_cfg = {
    .output_invert   = !BUZZER_ACTIVE_HIGH_FLAG, // Invert if not active-high
    .gpio_num        = BUZZER_PIN,
    .timer_idx       = BUZZER_PWM_TIMER_IDX,
    .channel_idx     = BUZZER_PWM_CHANNEL_IDX,
    .freq_hz         = BUZZER_PWM_FREQ_HZ,
    .resolution_bits = BUZZER_PWM_RESOLUTION_BITS,
    .duty_percent    = BUZZER_PWM_DUTY_PERCENT,
};
```

`board_init()` übergibt es an `buzzer_configure()`, wenn `ESP3D_BUZZER_FEATURE` gesetzt ist. PiBot: `BUZZER_PWM_DUTY_PERCENT` = 15 (reduziert, weil vermutet wird, dass die Stromspitzen des SC8002B bei schnell wiederholten Tastenpiepsen BROWNOUT-Resets verursachen, 2026-11-01, am Board noch nicht bestätigt). Die Lautstärke ist zur Build-Zeit festgelegt: Es gibt keine Benutzereinstellung für die Lautstärke.

Das Feld `output_invert` verarbeitet sowohl active-high- als auch active-low-Buzzer, ohne die Treiberlogik zu ändern: `!BUZZER_ACTIVE_HIGH_FLAG` invertiert das GPIO-Signal für active-low-Hardware, sodass die Ansteuerungswelle bei beiden Polaritäten korrekt bleibt.

Boards ohne physischen Buzzer lassen `ESP3D_BUZZER_FEATURE` in ihrer CMakeLists auf OFF, oder definieren `BUZZER_PIN` als `GPIO_NUM_NC`. Im zweiten Fall liefert die Prüfung `GPIO_IS_VALID_OUTPUT_GPIO` des Treibers beim Konfigurieren `ESP_ERR_INVALID_ARG` zurück.

---

## Buzzer der Factory-App & des Bootloaders

Die Factory-Testanwendung und der benutzerdefinierte Bootloader verwenden vollständig getrennte, minimalistische Buzzer-Implementierungen. Diese haben **keine Abhängigkeit** vom Buzzer-Stack der Haupt-Firmware.

### Factory-App (GPIO-Bit-Banging)

**Speicherort:** `boards/*/Factory/main/buzzer.c` und `buzzer.h`

Implementiert als direkte GPIO-Toggle-Schleife mit `esp_rom_delay_us`. Kein LEDC, keine FreeRTOS-Tasks.

```mermaid
flowchart LR
    A([buzzer_init]) --> B[gpio_config OUTPUT]
    B --> C[gpio_set_level 0]

    D([buzzer_beep_short]) --> E{GPIO_IS_VALID_GPIO?}
    E -- Nein --> SKIP([return])
    E -- Ja --> F["GPIO mit BEEP_FREQ_HZ umschalten\nfür BEEP_DURATION_MS Zyklen"]
```

Boards ohne Buzzer-Hardware definieren `BUZZER_PIN` als `GPIO_NUM_NC`; die Bedingung `GPIO_IS_VALID_GPIO(BUZZER_PIN)` macht beide Funktionen auf diesen Boards zu sicheren No-Ops.

### Benutzerdefinierter Bootloader (GPIO-LL)

**Speicherort:** `boards/pibot_pendant_v1_0/Factory/custom_bootloader/hooks.c`

Vor dem Start des RTOS-Schedulers verwenden die Bootloader-Hooks `gpio_ll_set_level()` direkt und umgehen die Treiberschicht vollständig:

| Funktion | Erzeugter Ton |
|---|---|
| `beep_short()` | 2700 Hz, 100 ms |
| `beep_confirm()` | 2700 Hz 150 ms → 100 ms Stille → 3200 Hz 150 ms |

Diese Funktionen liefern eine akustische Bestätigung für per Taster ausgelöste Factory-Reset-Ereignisse während der Bootloader-Phase, in der kein Heap, kein RTOS und keine Einrichtung der LEDC-Peripherie verfügbar ist.

### Zusammenfassung: Drei Buzzer-Kontexte

```mermaid
graph LR
    A["Bootloader\ngpio_ll_set_level\nKein RTOS, kein Heap"] --> B["Factory-App\nGPIO-Toggle + esp_rom_delay_us\nKein LEDC, keine Tasks"]
    B --> C["Hauptfirmware\nLEDC-PWM + esp_timer-Sequencer\nSoundmodul"]
```

Die Factory-Apps behalten ihre eigenen Kopien von `buzzer.c`, unabhängig vom Treiber der Haupt-Firmware.

---

## Build-Konfiguration

```cmake
# CMakeLists.txt
OPTION(BUZZER_SERVICE "Buzzer service" OFF)
```

`cmake/features.cmake` wandelt es in `-DESP3D_BUZZER_FEATURE=1` um. Ohne dies wird das Soundmodul nicht gebaut, die UI-Makros bleiben leer, `board_init()` überspringt `buzzer_configure()` und es wird kein LEDC-Timer und kein Kanal zugewiesen.

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [bsp_board_initialization](bsp_board_initialization.md) | `board_init()` ruft `buzzer_configure()` mit dem boardspezifischen `buzzer_cfg` auf |
| [bsp_buzzer](bsp_buzzer.md) | BSP-Ansicht des Treibers |
| [ui_core](ui_core.md) | UI-Sound-Makros, `reloadDefinitions()`-Aufruf in `UIManager::initialize()` |
| [esp3d_commands](esp3d_commands.md) | `[ESP250]` Rohton, `[ESP910]` aktivieren / deaktivieren |
| [update_service](update_service.md) | `/esp3dsound.ini` SD-Update (`ESP3DUpdateType::sounds`) |
| [tools_resource_generation](tools_resource_generation.md) | Generierung des `sounds`-Blobs |
| [factory_app](factory_app.md) | Unabhängige Buzzer-Implementierungen der Factory-Apps und des benutzerdefinierten Bootloaders |
