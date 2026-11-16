# tests/

pytest, run with `make test`. The layout mirrors `libs/`, `extractor/` and `app/`.

`web/` holds Node tests (`node --test`, `make test-web`, in the pinned Node container) for the page's plain-data
modules, those without DOM or three.js (the change set, `web/edits/change_set.js`). `make check` runs both.

The file-format tests (step 2) run against real 0.5.3 files.

**Does not live here:** test data that comes from the game; it is read from `WOW_DATA_PATH`.
