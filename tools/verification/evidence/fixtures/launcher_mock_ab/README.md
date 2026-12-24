# launcher-mock-ab fixture

Two interchangeable Launcher UI documents (`launcher_a.json`, `launcher_b.json`)
plus one app document (`app.json`) that must compile identically no matter which
launcher is generated. They are **mock launcher UIs for the startup-selection
parity check**, not production launchers and not a replacement for Agent A's
`app/brookesia_app_mode_b_launcher`.

Consumed by `tools/verification/check_scene_fixtures.py --fixture launcher-mock-ab`
from `run_poc.py` (POC-LAUNCHER, IT-02):

- each launcher document must generate a distinct screen id;
- `app.json` must produce a byte-identical IR under both launcher builds, which
  is the host-side half of "two launchers start the same app";
- the runtime half (AppRole/LauncherProvider/owner/home) stays in
  `tools/golden/host/app_model_test`, and the real-board half stays a device
  acceptance report.

SKIP/NO_DATA is INCOMPLETE; this fixture never turns a missing device leg into
a PASS.
