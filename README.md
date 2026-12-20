# Dünger & Saatgut

Handy-App zur Lagerverwaltung von zugekauftem **Mineraldünger** und **Saatgut** auf einem Milchviehbetrieb.

**App öffnen:** https://kanadst.github.io/duenger-saatgut/

## Funktionen
- Bestand pro Produkt und Lagerort
- Einkauf mit Gebinde-Auswahl (Big Bags, Säcke, lose, eigene Größe), Preis, Lieferant und Rechnungsfoto (Kamera oder Galerie)
- Entnahme mit Verwendungszweck, Umlagern, Inventur
- Vorjahreszahlen nachtragen
- Auswertung: Kosten, Verbrauch, Reinnährstoffe (N, P₂O₅, K₂O, MgO, S, CaO), Verbrauch pro Monat, Jahresvergleich
- Datensicherung (Export/Import) und Excel-Export (CSV)

## Technik
- Reine Web-App (HTML, CSS, JavaScript), keine Abhängigkeiten, kein Server
- Daten liegen nur auf dem Handy (IndexedDB), funktioniert offline (Service Worker)
- Läuft kostenlos über GitHub Pages

Bei Änderungen an den Dateien in `sw.js` die Versionsnummer `CACHE` erhöhen, damit Handys die neue Version laden.
