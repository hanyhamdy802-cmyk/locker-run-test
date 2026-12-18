# Slice harness

Frame capture, telemetry probe and deterministic recording for the path engine.
Needs Chrome at /usr/bin/google-chrome and ffmpeg at /opt/instinct/media/bin/ffmpeg.

    node tools/harness/capture.js frames <outdir> <dist,dist,...> [settleMs] [?slice=1]
    node tools/harness/capture.js video <out.mp4> [?slice=1] [seconds]
    node tools/harness/probe.js "[dist,...]"        # camera, hero, ground, visible meshes
    node tools/harness/record.js <out.mp4> [fps] [?slice=1] [maxSeconds]

`record.js` steps the game by exactly 1/fps per captured frame (window.__manualStep
holds the render loop off the simulation), so the recording runs at real game
speed however slowly headless Chrome renders. It needs an uninterrupted window:
about 8 minutes at 8 fps for the 62 s example run.
