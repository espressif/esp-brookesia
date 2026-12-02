# aot-launcher fixture

`launcher.json` is an AOT `viewScreen` (`aot.prewarm`, staged create) used to
prove the C AOT Launcher leg of IT-03: the launcher document must compile
through `jsonui_codegen build` for every MVP target geometry
(`480x480`, `800x480`, `1024x600`), exactly like the app document does.

Consumed by `tools/verification/check_scene_fixtures.py --fixture aot-launcher`
from `run_poc.py` (IT-03). The build proves generation, not startup selection:
startup-only `LauncherConfig` selection and the two-launcher swap stay in
`tools/golden/host/app_model_test`, and the real-board leg stays a device
acceptance report. A missing target build is INCOMPLETE, never PASS.
