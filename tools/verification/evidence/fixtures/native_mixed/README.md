# native-mixed-page fixture

`root.json` holds the runtime + AOT page pair of the mixed scenario: one plain
`viewScreen` (`mixed_runtime`) and one AOT `viewScreen` (`mixed_aot`, prewarm +
staged create) that must share the ScreenManager with a native page.

Consumed by `tools/verification/check_scene_fixtures.py --fixture native-mixed`
from `run_poc.py` (POC-NATIVE-MIXED, IT-04): the document must generate both
screens and the AOT sidecar must mark only `mixed_aot` as AOT. The native page
itself is registered by `app_model_test` / `screen_manager_test`; owner/layer
and no-orphan assertions stay there, and the real-board leg stays a device
acceptance report. Missing runtime/AOT generation is INCOMPLETE, never PASS.
