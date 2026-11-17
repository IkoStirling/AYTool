# AYTool offline 2D lip sync

Run `lip_sync.py` with Python 3.11 or later. Install Pillow for image validation
and export. FFmpeg with a working H.264 encoder and AAC is needed for MP4.
For automatic analysis, supply a local Rhubarb binary or an installed MFA
command with a matching acoustic model and dictionary. The tool runs against
local files and accepts the path to each optional executable.

## Author a project

Use an existing PNG for each mouth shape. Paths are relative to the project
file and must stay below that directory. The pixel origin is the top-left.
Each mouth image is placed at `anchor - pivot` on the RGBA canvas and clipped
at its edges. Keep the canvas consistent with the character art in the host.

```json
{
  "format": "AliyatLipSyncProject",
  "schemaVersion": 1,
  "audio": {"path": "voice.wav", "sourceStartFrame": 0},
  "canvas": [1920, 1080],
  "anchor": [980, 480],
  "restMouthId": "rest",
  "mouths": {
    "rest": {"path": "mouths/rest.png", "pivot": [30, 18]},
    "open": {"path": "mouths/open.png", "pivot": [35, 25]}
  },
  "overrides": [{"startUs": 120000, "endUs": 330000, "mouthId": "open"}]
}
```

Choose mono or stereo PCM16 WAV. `sourceStartFrame` and optional
`sourceFrameCount` count PCM frames (one sample per channel). Defaults are zero
and the rest of the file. All mouth intervals are integer microseconds relative
to the chosen region. They are ordered and half-open. Gaps use the rest mouth.
Edit `overrides` to correct or manually author the timeline. They take
precedence over automatic results and remain in the project across analysis runs.

## Analyze, validate and export

```powershell
python lip_sync.py analyze --project project.json --mapping rhubarb-map.json --out analysis.json
python lip_sync.py validate --project project.json --analysis analysis.json
python lip_sync.py export --project project.json --analysis analysis.json --out take01 --fps 30000/1001 --format all
```

For a manual track, omit `--analysis`. Rhubarb defaults to its language-agnostic
`phonetic` recognizer. For English, use `--recognizer pocketSphinx` and
optionally supply a UTF-8 `--transcript` as a dialogue hint. The mapping
is a JSON object from Rhubarb codes to project mouth IDs. For the two-image
example, `{"A":"rest","B":"open","C":"open","D":"open","E":"open","F":"open","G":"open","H":"open","X":"rest"}`
is enough to exercise the pipeline. Use distinct artwork and routes for
production. Every emitted Rhubarb code must have a mapping.

To align a known transcript to phonemes, use MFA's dictionary-based command:

```powershell
python lip_sync.py analyze --project project.json --backend mfa --transcript dialogue.txt --dictionary mandarin_china_mfa --acoustic-model mandarin_mfa --mapping phones-map.json --out aligned.json
```

Use `--mfa-command align_one_legacy` for MFA versions that expose the
dictionary-based command under that name. Use `--mfa-pretokenized` for a
transcript whose words are already separated by spaces and match the
dictionary. For ordinary unsegmented Mandarin text, follow the setup in
[MFA's Mandarin example](https://montreal-forced-aligner.readthedocs.io/en/stable/first_steps/alignment_example.html).
Map the actual phone strings from
the selected model's phone set to project mouth IDs. Unmapped speech labels
use rest and appear in `unmappedLabels`; common silence labels use rest. The
adapter expects one phone tier. Generated analysis is tied to the selected
PCM checksum, source range, rate and channel count. It records normalized
backend labels in `sourceCues` alongside the mapped `intervals`, and records
the recognizer or alignment configuration in `provider`.
MFA alignment averages both stereo channels into a temporary mono WAV. If
phase cancellation reduces the mix energy below one tenth of the stronger
channel's energy, MFA uses that channel for alignment. The analysis identity
and exported WAV retain the original channel layout and PCM.

Use `--input-result result.json` to import a Rhubarb or MFA result produced
elsewhere. Its time zero must already match the selected WAV region.

## Export contract

The new output directory contains `lip-sync.json`, the exact selected
`dialogue.wav` and the source mouth PNGs referenced by the track. Optional
`frames/frame_00000000.png` onward are straight-alpha RGBA and contain only the
mouth overlay. Set the image sequence's frame rate to the exported rational
`fps` before aligning it to the dialogue. The first image corresponds to the
selected source audio start. MP4 (`mouth.mp4`) uses a solid RGB background
(`--background`, six hex digits), with even dimensions and the selected
dialogue padded to the video boundary. Use `--ffmpeg` with an absolute path if
it is outside PATH and `--video-encoder` to select another H.264 encoder.

The UTF-8 interchange document is `AliyatLipSyncTrack` schema 1. Its
`intervals` contain the final mouth IDs across `[0,durationUs)`, and
all embedded media paths are relative to the bundle. `audio.sourceStartFrame`
refers to the original source, while byte zero of the bundled audio data
corresponds to clip time zero. `media` describes which optional outputs exist.
Frame n samples at `n × fps.denominator / fps.numerator` seconds. Existing
analysis files and export directories are preserved.

Run the module tests from the repository root:

```powershell
python -B -m unittest discover -s AYRuntime/AYTool/lip_sync -v
```

For the MP4 integration case, set `AY_LIP_SYNC_TEST_FFMPEG` and
`AY_LIP_SYNC_TEST_FFPROBE` to the executable paths. Set
`AY_LIP_SYNC_TEST_VIDEO_ENCODER` if that build uses an encoder other than
`libx264`.

For the Rhubarb integration case, set `AY_LIP_SYNC_TEST_RHUBARB` to a complete
Rhubarb installation's executable and `AY_LIP_SYNC_TEST_DIALOGUE` to a PCM16
WAV containing clear speech. The test executes recognition, resolves an
authored override and verifies the exported track against the selected audio.

Upstream interfaces: [Rhubarb CLI](https://github.com/DanielSWolf/rhubarb-lip-sync)
and [MFA single-file alignment](https://montreal-forced-aligner.readthedocs.io/en/stable/user_guide/workflows/alignment.html).

## Adobe 2022 panels

The [Aliyat Lip Sync CEP panel](adobe/README.md) can author and save the
project inside Premiere Pro or After Effects. It invokes the same CLI to
analyze dialogue and build a compatible bundle before creating a timeline
overlay. Existing command-line projects and interchange packages can also be
opened in the panel.
