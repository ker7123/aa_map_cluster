# Where things stand (2026-12-10 01:30 KST) - read this first in a new chat

## Cluster (this repo, native/ker-cluster)
- ker-cluster 0.3.6 log (2026-12-10): no refused pictures, pictures on the display in 97-674 ms, animation sent - but
  on the car the change only "ticks" in steps (no smooth animation), sometimes late. Likely the renderer's (RAMSES real-time)
  animations are not seen interpolating (start stamped with the MGU clock, played on the KOMBI's: unconfirmed).
- 0.3.7: mode change keys played by the service (Mover.keys -> uniform every 33 ms, FRAME), base crossfade too (hiA);
  mode name fade reuses one anim id (0.3.3 "at most 16 animations a layer"); change while switched off: no 8 s wait;
  log "mode animation start after N ms". To test on the car: smooth now? If yes, needles may have the same problem
  (they use renderer animations, 66-260 ms each) -> consider sending them from the service too.
- Map on cluster (carplay-map 0.4.1) and the black box fix (cut-out over the gear letter): confirmed OK on the car.
- Signals verified: speed /64, RPM x0.25, temp -48, fuel L/65, gear PT.dataDisplayGearboxSecure dummy4,
  mode FES.statusFESVehicleDynamicSwitchHMI (COMFORT, SPORT_DYNAMIC, SPORT_INDIVIDUAL, SPORT_EXPERT = sport+, ECO_PRO_*),
  Auto Hold VSM.StandStillFunction.statusAutoH (indicator design: preview first).
- Turn signal and stock warning lights: drawn by BMW on top, fine. Blink: 640 ms period.

## Ambient light (ker7123/ker_ambient)
- Works: BDC job 2E DA 5E [ID][on][bright][R][G][B][sec] over TASU, default session. Light map: ker_ambient/docs/LIGHT-MAP.md
  (IDs 1-18; ID 0 = all but rear footwells). ~200 ms per command. New colour while on is ignored -> off first.
  Green > 128 lost on most modules.
- 0.2.0 pushed: front door top (3 right, 14 left) blinks amber with the car's turn signal. To test on the car:
  sync with the cluster arrow, 3-blink, hazard.
- Later: blind spot (LCA signal not received by the logger yet), parking sensors by zone.

## User preferences
- Korean replies. Design changes: preview first, ask before changing.
- Suggest a new chat when a session gets long.
