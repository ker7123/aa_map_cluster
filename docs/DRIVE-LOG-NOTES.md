# Drive signal logger + ambient light app notes (ker7123, 2026-12-09)

## Car
2020 BMW G02 X4 M40i, MGU, iDrive 7 MainApp. Store source: ker7123/aa_map_cluster (main).

## Tools
- `ker-drive-logger` 0.6.0 (native/drive-logger): background service from boot. Listens only. Logs changes as JSON lines to
  `/var/opt/ker-drive-logger/logs/drive-<boot time>.jsonl` (8 MB per file, 40 MB total, oldest removed).
  Line: `{"t": ms since start, "k": kind, "s": "Tag.name", "v": value, "spd": last speed}`; kinds: v value, up service reached
  (direct/generator), avail, n note, sum counts every 60 s, w wall clock every 5 min, start/stop.
- `ker-someip-export` 1.2.0: copies the logs to USB `mgu-export/drive-logs/`; red message starts with
  `DRIVE LOG: files, KB, lines; turn n, LCA n, LCAq n, sideL n, EPB n, mode n, gear n; LCA service reached / NOT reached`.

## USB (logger 0.4.0)
- Originals stay in /var/opt/ker-drive-logger. With a USB stick in, copies to `<stick>/ker-drive-log/logs` and `/caps`
  60 s after start and every 10 min (remount rw only for the copy, then ro). No export tool needed; export 1.2.0 still works.

## Centre screen (logger 0.6.0)
- Whole centre screen (`winston-grabber -s center`, RGBA 1920x720) every 10 s while moving, saved only when the picture
  changed, gzipped off the event loop: `/var/opt/ker-drive-logger/center/scr-<boot>-<sec>.raw.gz`, 300 MB ring, none below
  300 MB free. For the Naver sign samples (HUD) and the map position. Phone notifications on screen are captured too.
- Fuel: already in `KombiIF.statusRangeTankStatus` (`fluidLevelFuelTank` litres, 255 = none; `range` km, 4095 = none;
  bimmer-lab cluster_themes reads it the same way). High beam: no known name; 0.6.0 subscribes a few guesses (Light, LightSw).
- TPMS pressures are not notified by the car (other apps poll them) - this logger only listens, so expect none.

## USB app (logger 0.5.0+ + app `ker_drive_log_usb`, "Drive log -> USB"; 0.2.0 needs logger 0.6.0)
- Logger 0.5.0 opens `/dev/shm/ker-drive-logger/ctl.sock` (NDJSON, group tm_oap_app 0660, as carplay-map):
  `{"cmd":"status"}` / `{"cmd":"copy"}` -> `{"ev":"status", version, upSec, busy, logs{n,bytes}, caps{n,bytes}, turn, lca,
  usb[{mp,ro,freeMB}], last{agoSec,why,ok,text}}` on connect, after each command and every 2 s.
- A copy now checks every source file against the stick (size): `logs a/b, caps c/d on USB` or `NOT all on USB`.
- The app page (iDrive app list): recording minutes, file counts and size; turn signal / lane change warning counts;
  USB found + free space; last copy result; button "Copy to USB now" (off while no stick, copying, or no logger).
  Needs app-privacy (like Map on cluster). Test: `node app/ker_drive_log_usb/tools/test_control.js` (real logger, fake stick).

## Today at the car (2026-12-09)
1. Store: install `Drive signal logger` 0.6.0 and `Drive log -> USB` 0.2.0. FAT32 stick in.
2. Parked: phone video of the cluster (60 fps, sound on): left 10 s, right 10 s, hazards 10 s.
   Purpose: does `Indicators` byte 0 toggle with the flash (HUD flash matched the cluster)? Compare intervals, not clocks.
3. Optional short drive: blind spot stage 1 / 2 on a multi-lane road, PDC / side protection in a car park, Auto Hold, drive modes.
4. Open `Drive log -> USB`, press "Copy to USB now", wait for "Copied ...: OK", unplug. Upload the video + `ker-drive-log/`.
5. Keep the logger installed until the drive items are done.

## Reading the logs (tools/drive-log)
- `python3 tools/drive-log/analyze.py <ker-drive-log folder>` -> `analysis/report.md`, `timeline.csv`, `gallery.html`, `png/`.
  Report: services reached and names the car lacks; every signal with change count and values; test segments split at
  hazard presses (turn signal presses inside a segment counted separately); turn signal episodes (2 changes = on/off only,
  many ~0.33 s apart = the value follows the flash); periodic signals = flash phase candidates; lane change warning
  changes with bytes, speed and the turn signal at that moment; USB copies. Captures: raw RGBA (BGRA, `--order rgba` to flip) -> PNG.
- `python3 tools/drive-log/make_fake_log.py <dir>` makes a made-up folder to test it (Pillow needed for PNG).
- Flash phase check with the phone video: compare the report's median gap of the turn signal episode with the arrow's
  on/off interval in the video (intervals, not clocks).

## Telltales (startup photo 2026-12-09, Comfort, stock theme)
- In the screen, drawn by the cluster above any theme (no signal needed): left column brake (!), tyre pressure, ABS, DSC;
  right column parking brake (P), steering (!); bottom red seat belt / passenger airbag row.
- LEDs outside the screen (never covered): green side lights; amber engine check, DSC OFF.
- Theme content (gone when covered, our app draws what it needs): speed limit sign (30), check control text box, gear P,
  drive mode text, outside temp, range, clock, battery icon, engine COLD, consumption gauge. Not in the photo
  (need the drive): high beam / auto high beam, fog lights, Auto Hold (green A), ACC, lane assist.
- Matching method: hazard lights once as a separator between each test (Indicators byte 1 = 03 is easy to find);
  whatever changes between two separators belongs to that test.

## Cluster captures (logger 0.3.0)
- Finds the cluster screen name for `winston-grabber` by trying cluster, kombi, ic, instrument, ... (result: `"k":"cap","s":"screens"` line).
- Snaps 5 / 20 / 45 s after start, 0.8 s after a telltale candidate changes, and on any turn signal / hazard change
  (hazards = manual snap button). Raw RGBA gzipped in /var/opt/ker-drive-logger/caps (150 / 60 MB max, stops below 300 MB free).
- USB export 1.2.0 copies them to `mgu-export/drive-caps/`. Telltales drawn by the cluster itself may be missing in the capture.

## Known signals (this car)
- Turn signals: `de.bmw.body.Light` 0x5532 `Indicators` event 0x8001 (Cluster Redline probe, 2026-12-02).
  Byte 0: 00 off / 01 on. Byte 1: 01 left, 02 right, 03 hazards. Sent on change only, no flash phase -> the app makes the blink (~1.5 Hz).
  `IndicatorSteeringColumn` 0x8005 = stalk position (04/08 left tip/full, 01/02 right), not needed.
- Lane change warning (blind spot, mirror triangle; HUD shows it, colour changes with the turn signal on that side = stage 2):
  `de.bmw.dass.driverassistanceapplications.LateralCollisionAvoidance` 0xd005, event `requestWarningSteeringWheelExteriorMirror` 0x8001,
  field `lateralCollisionAvoidanceQualifiers` 0x8002. Not offered while parked (probe) -> expected only while driving. Byte meaning: from the drive log.
- Side protection (ultrasonic, low speed): FASuS 0xb50e `statusDistanceSideProtectionLeft/Right` 0x8022/0x8023.
- Auto Hold candidate: VehicleStabilizationManagement 0x7534 `displayEPBOperation`.

## Ambient light app plan (own app, own use only)
- Light control: only through the body controller (BDC) workshop jobs over the head unit's diagnostic gateway (UDS 2E DA 5E / 2E E3 D1,
  per LIN module, colour shown up to 254 s). The car's `AmbientLight` 0xb09e service has settings only, no colour command.
  IterioDev Ambient Light (iteriodev-comfort, PolyForm Strict: no copying or derived work) uses that route; write our own code from scratch.
- Why the IterioDev app feels slow: every colour = sequential diagnostic writes per module, app caps at 4 updates/s, drive mode polled 1 s.
  Ours: write only the zones that change (turn signal: that side's door line), event-driven inputs.
- Behaviour draft: turn signal -> that side door line amber blink; LCA stage 1 -> amber steady; stage 2 -> red fast blink; off -> back to own colour.
- Order: cluster app body first, then ambient light app.
