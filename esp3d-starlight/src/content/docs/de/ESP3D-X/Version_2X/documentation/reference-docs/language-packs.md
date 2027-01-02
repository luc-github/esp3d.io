---
title: "Sprachpakete"
---

Diese Anleitung erklärt, wie Sie die Anzeigesprache des CNC-Handbediengeräts umschalten, eine Sprache über die SD-Karte installieren oder ersetzen und Ihre eigene Übersetzung schreiben.

---

## Verfügbare Sprachen

Die Bildschirme des CNC-Handbediengeräts werden **standardmäßig auf Englisch** angezeigt — dies ist in der Firmware fest integriert und immer verfügbar, selbst wenn alle anderen Sprachen entfernt oder beschädigt wurden.

Es können gleichzeitig bis zu **3 zusätzliche Sprachen** installiert werden. **Französisch, Spanisch und Italienisch** sind standardmäßig in der Firmware enthalten.

---

## Die Sprache auf dem Gerät umschalten

1. Öffnen Sie **Settings → Language**.
2. Die Liste zeigt Englisch sowie alle derzeit installierten Sprachen.
3. Wählen Sie eine Sprache und drücken Sie die Taste **Set/Select**.

Die Änderung wird sofort übernommen — ein Neustart ist nicht erforderlich. Wenn Sie es sich anders überlegen, öffnen Sie einfach erneut dieselbe Ansicht und wählen eine andere Sprache (Englisch ist immer in der Liste enthalten).

Eine Taste **Refresh** in dieser Ansicht liest die installierten Sprachen neu ein — nützlich direkt nach der Installation eines neuen Pakets von der SD-Karte, ohne dorthin und zurück zu navigieren.

---

## Eine Sprache über die SD-Karte installieren oder ersetzen

> ⚠️ Für dieses Verfahren ist ein CNC-Handbediengerät mit SD-Kartensteckplatz erforderlich.

1. Besorgen Sie eine Datei `ui_<code>.lng` für die gewünschte Sprache — zum Beispiel `ui_de.lng` für Deutsch. Dies ist eine einfache Textdatei mit den übersetzten Menütexten (siehe [Eigene Übersetzung erstellen](#eigene-übersetzung-erstellen) weiter unten, wenn Sie selbst eine schreiben).
2. Kopieren Sie sie in das **Wurzelverzeichnis** der SD-Karte (nicht in einen Unterordner).
3. Legen Sie die Karte ein und schalten Sie das CNC-Handbediengerät ein. Der Bildschirm zeigt einen laufenden Update-Vorgang an, danach startet das Gerät automatisch neu.
4. Nach dem Neustart wird die Datei umbenannt:
   - `ui_de.ok`, wenn alles gut funktioniert hat,
   - `ui_de.bad`, wenn etwas mit der Datei nicht in Ordnung war (siehe [Fehlerbehebung](#fehlerbehebung) weiter unten).
5. Öffnen Sie **Settings → Language**, um die neu installierte Sprache auszuwählen.

**Welchen Slot verwendet sie?** Jede Datei `.lng` zielt auf einen von 3 Sprach-Slots ab (im Inneren der Datei selbst deklariert, siehe `target_slot` weiter unten). Wenn Sie ein neues Paket in einen Slot installieren, wird die Sprache, die sich dort derzeit befindet, **ersetzt** — installieren Sie zum Beispiel ein deutsches Paket mit demselben Slot wie das standardmäßig enthaltene französische Paket, wird Französisch durch Deutsch ersetzt. Englisch ist nie betroffen; es wird in keinem Slot gespeichert.

**Mehrere Sprachen auf einmal installieren:** Sie können bis zu 3 `.lng`-Dateien gleichzeitig auf der SD-Karte ablegen (eine pro Slot) — alle werden beim selben Neustart übernommen.

---

## Eigene Übersetzung erstellen

Ausgangspunkt: die Vorlagendatei `tools/language_packs/template.lng` im Firmware-Repository. Sie enthält jeden übersetzbaren Text (etwa 170 Einträge) mit seinem englischen Standardwert, bereit zur Übersetzung. Eine vollständig kommentierte Formatreferenz finden Sie zusätzlich unter `docs/ui_resources/ui_lang.lng.example`.

### Dateistruktur

```ini
[info]
code=de
name=Deutsch
target_slot=1

[translations]
l_0=Deutsch
l_1=Einstellungen
```

- **`[info]`**
  - `code` — ein kurzer Sprachcode (z. B. `de`, `pt`, `nl`). Dies ist das, was Sie in den Dateinamen schreiben (`ui_<code>.lng`) und was als aktive Sprache gespeichert wird.
  - `name` — der Anzeigename, der in der Liste **Settings → Language** angezeigt wird (z. B. `Deutsch`).
  - `target_slot` — welchen der 3 verfügbaren Slots dieses Paket belegt: **1, 2 oder 3**. Wählen Sie einen Slot, der nicht bereits von einer Sprache belegt ist, die Sie behalten möchten (die mitgelieferten Standards sind Französisch = 1, Spanisch = 2, Italienisch = 3).
- **`[translations]`** — eine Zeile pro Text, `l_<id>=<translated text>`. Sie müssen nicht jede einzelne Zeile übersetzen: Jede Zeile, die Sie weglassen (oder löschen), fällt auf dem Gerät einfach auf den englischen Text zurück — Sie sehen niemals eine defekte oder leere Beschriftung.

### Regeln und Einschränkungen

- **Behalten Sie die Platzhalter `%d`, `%s`, `%c` genau so, wie sie im englischen Text erscheinen**, in derselben Reihenfolge — die Firmware füllt sie zur Laufzeit mit einer Zahl, einem Text oder einem Buchstaben aus (zum Beispiel einer Werkzeugnummer oder einer Fehleranzahl). Wenn eine übersetzte Zeile nicht genau dieselben Platzhalter wie der englische Text enthält, ignoriert die Firmware sie und zeigt stattdessen den englischen Text an (ein Fehler kann das CNC-Handbediengerät also nie zum Absturz bringen, aber diese Zeile bleibt auf Englisch).
- **Der Zeichensatz ist begrenzt** auf das, was die Bildschirm-Schriftart des CNC-Handbediengeräts unterstützt: Standardbuchstaben, Ziffern und Satzzeichen (ASCII), das Gradzeichen, das umgedrehte `¡` und `¿` sowie lateinische Buchstaben mit Akzenten, wie sie in Französisch/Spanisch/Deutsch/Italienisch/Portugiesisch verwendet werden (à, é, ü, ñ, ç, ...). Zeichen außerhalb dieses Satzes — zum Beispiel die Ligaturen `œ`/`æ`, spitze Anführungszeichen «», geschweifte "smart" Anführungszeichen oder nicht-lateinische Schriften (Kyrillisch, Chinesisch, Arabisch, ...) — haben auf dem Bildschirm kein passendes Symbol und werden nicht korrekt angezeigt. Bleiben Sie bei einfachen geraden Anführungszeichen/Apostrophen.
- **Escape-Sequenzen** `\n` (neue Zeile), `\t` (Tabulator), `\r` und `\\` werden im übersetzten Text unterstützt, genau wie in der englischen Quelle.
- **Halten Sie Übersetzungen angemessen kurz.** Buttons und Beschriftungen haben auf dem kleinen Bildschirm des CNC-Handbediengeräts wenig Platz; eine deutlich längere Übersetzung als das englische Original kann mit `...` abgeschnitten werden.
- **IDs (`l_<id>`) sind fest** — nummerieren Sie sie niemals selbst um oder verwenden Sie sie erneut. Wenn Sie ein bestehendes Paket nach einem Firmware-Update aktualisieren, laden Sie die aktuelle `template.lng` erneut herunter, um neu hinzugekommene IDs zu sehen, anstatt Zahlen zu erraten.

### Ihre Arbeit überprüfen

Die drei mitgelieferten Pakete — `resources/lang/ui_fr.lng`, `ui_es.lng`, `ui_it.lng` im Firmware-Repository — sind vollständige, funktionierende Beispiele, die Sie zur Orientierung öffnen können (Formatierung, Escape-Sequenzen, Zeilenlänge in der Praxis).

---

## Fehlerbehebung

| Symptom | Wahrscheinliche Ursache | Lösung |
|---|---|---|
| Die Datei wird nach dem Neustart zu `ui_<code>.bad` | `target_slot` fehlt, liegt außerhalb des Bereichs (muss 1-3 sein) oder wird bereits falsch verwendet; `code`/`name` fehlen; die Datei enthält keine gültigen Übersetzungszeilen; oder die Datei ist größer als die feste Paketgröße (8 KB) | Prüfen Sie, ob der Abschnitt `[info]` vollständig ist und `target_slot` 1, 2 oder 3 ist; entfernen Sie unnötige Kommentare/Einträge, wenn die Datei zu groß ist |
| Die neue Sprache wird in **Settings → Language** nicht angezeigt | Die Datei wurde nicht in `.ok` umbenannt (stattdessen auf `.bad` prüfen) oder die Datei liegt nicht im Wurzelverzeichnis der SD-Karte | Prüfen Sie das Umbenennungsergebnis; achten Sie darauf, dass die Datei direkt im Wurzelverzeichnis der Karte liegt und nicht in einem Unterordner |
| Nach dem Sprachwechsel sind einige Beschriftungen noch auf Englisch | Das installierte Paket enthält keine Übersetzung für diesen bestimmten Text (eine fehlende `l_<id>`-Zeile) | Erwartbares Verhalten — ein unvollständiges Paket fällt für alles, was es nicht übersetzt, immer auf Englisch zurück; fügen Sie die fehlende(n) Zeile(n) hinzu, wenn Sie sie übersetzt haben möchten |
| Text wirkt auf dem Bildschirm falsch/fehlt (leere Kästen, falsche Zeichen) | Die Übersetzung verwendet ein Zeichen, das von der Schriftart des CNC-Handbediengeräts nicht unterstützt wird (siehe [Einschränkung des Zeichensatzes](#regeln-und-einschränkungen)) | Ersetzen Sie das nicht unterstützte Zeichen durch ein einfaches ASCII-Äquivalent |
| Ein Button-/Beschriftungstext wird mit `...` abgeschnitten | Die Übersetzung ist deutlich länger als das englische Original und passt nicht in den verfügbaren Platz | Kürzen Sie die Übersetzung |

---

## Siehe auch

- [`ui_resources_customization.md`](ui-resources-customization.md) — Anpassen von Symbolen, Schriftarten und Designfarben (derselbe Update-Mechanismus über die SD-Karte, dieselbe `ui_resources`-Partition).
- `docs/ui_resources/ui_lang.lng.example` — vollständig kommentierte Referenz zum `.lng`-Format.
- `docs/ui_resources/development.md`, Abschnitt "Language packs (LNG1 blobs)" — technische/interne Referenz (Partitionsaufbau, ID-Zuordnungsmechanismus) für Firmware-Entwickler.
