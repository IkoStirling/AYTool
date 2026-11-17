from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import shutil
import subprocess
import unittest
from unittest.mock import patch
import wave

from PIL import Image

from analysis import map_events, mfa_events, rhubarb_events
from core import Interval, Project, parse_fps, read_json, write_json
from lip_sync import main


class LipSyncTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.manifest = self.root / "project.json"
        self.audio = self.root / "source.wav"
        self.save_wav(0)
        Image.new("RGBA", (2, 2), (255, 0, 0, 128)).save(self.root / "open.png")
        Image.new("RGBA", (1, 1), (0, 0, 255, 255)).save(self.root / "rest.png")
        self.document = {
            "format": "AliyatLipSyncProject", "schemaVersion": 1,
            "audio": {"path": "source.wav", "sourceStartFrame": 4000, "sourceFrameCount": 8000},
            "canvas": [5, 3], "anchor": [2, 1], "restMouthId": "rest",
            "mouths": {"open": {"path": "open.png", "pivot": [1, 1]},
                       "rest": {"path": "rest.png", "pivot": [0, 0]}},
            "overrides": [{"startUs": 100_000, "endUs": 400_000, "mouthId": "open"}],
        }
        write_json(self.manifest, self.document)

    def save_wav(self, value):
        with wave.open(str(self.audio), "wb") as target:
            target.setparams((1, 2, 8000, 12000, "NONE", ""))
            target.writeframes(bytes((value, 0)) * 12000)

    def cli(self, command, *args, exit_code=0):
        output = StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            code = main([command, "--project", str(self.manifest), *map(str, args)])
        self.assertEqual(code, exit_code, output.getvalue())
        return output.getvalue()

    def test_override_splits_generated_interval_and_preserves_exact_boundaries(self):
        project = Project.read(self.manifest)
        identity = project.audio.snapshot()
        automatic = {
            "format": "AliyatLipSyncAnalysis", "schemaVersion": 1, "audio": identity,
            "intervals": [{"startUs": 200_000, "endUs": 600_000, "mouthId": "rest"}],
        }
        track = project.track(automatic, identity)
        self.assertEqual(track.intervals, (
            Interval(0, 100_000, "rest"), Interval(100_000, 400_000, "open"),
            Interval(400_000, 1_000_000, "rest"),
        ))
        self.assertEqual([track.sample(time) for time in (99_999, 100_000, 399_999, 400_000, 1_000_000)],
                         ["rest", "open", "open", "rest", "rest"])

    def test_export_reads_back_same_frame_choices_and_preserves_alpha(self):
        bundle = self.root / "bundle"
        self.cli("export", "--out", bundle, "--fps", "30000/1001")
        metadata = read_json(bundle / "lip-sync.json")
        self.assertEqual(metadata["audio"]["sourceStartFrame"], 4000)
        self.assertEqual(metadata["fps"], {"numerator": 30000, "denominator": 1001})
        self.assertEqual(metadata["frameCount"], 30)
        self.assertEqual(len(list((bundle / "frames").glob("*.png"))), 30)
        with wave.open(str(bundle / "dialogue.wav"), "rb") as clip:
            self.assertEqual(clip.getnframes(), 8000)
        for index in (0, 2, 3, 11, 12, 29):
            time_us = index * 1001 * 1_000_000 // 30000
            expected = next(row["mouthId"] for row in metadata["intervals"]
                            if row["startUs"] <= time_us < row["endUs"])
            with Image.open(bundle / "frames" / f"frame_{index:08d}.png") as image:
                self.assertEqual(image.getpixel((0, 0)), (0, 0, 0, 0))
                self.assertEqual(image.getpixel((2, 1)),
                                 (255, 0, 0, 128) if expected == "open" else (0, 0, 255, 255))
        self.assertIn("already exists", self.cli("export", "--out", bundle, exit_code=1))

    def test_export_keeps_windows_device_names_and_case_distinct_as_mouth_ids(self):
        self.document["mouths"]["NUL"] = self.document["mouths"]["rest"]
        self.document["mouths"]["Open"] = self.document["mouths"]["rest"]
        self.document["restMouthId"] = "NUL"
        self.document["overrides"].extend([
            {"startUs": 800_000, "endUs": 950_000, "mouthId": "Open"},
            {"startUs": 950_000, "endUs": 1_000_000, "mouthId": "open"},
        ])
        write_json(self.manifest, self.document)
        bundle = self.root / "portable"
        self.cli("export", "--out", bundle, "--fps", "20")
        for index, expected in ((0, (0, 0, 255, 255)), (2, (255, 0, 0, 128)),
                                (16, (0, 0, 255, 255)), (19, (255, 0, 0, 128))):
            with Image.open(bundle / "frames" / f"frame_{index:08d}.png") as image:
                self.assertEqual(image.getpixel((2, 1)), expected)

    def test_rhubarb_invocation_normalizes_real_cli_shape_and_checks_audio_identity(self):
        analysis = self.root / "analysis.json"
        mapping = self.root / "mapping.json"
        write_json(mapping, {"X": "rest", "D": "open"})

        def produce_result(command):
            self.assertEqual(command[:3], ["rhubarb", "-r", "phonetic"])
            with wave.open(str(command[-1]), "rb") as clip:
                self.assertEqual(clip.getnframes(), 8000)
            write_json(command[-2], {"mouthCues": [
                {"start": 0.4, "end": 0.6, "value": "D"},
            ]})

        with patch("analysis.run", side_effect=produce_result):
            self.cli("analyze", "--out", analysis, "--mapping", mapping)
        actual = read_json(analysis)
        self.assertEqual(actual["provider"], {"source": "process", "recognizer": "phonetic"})
        self.assertEqual(actual["sourceCues"], [{"startUs": 400_000, "endUs": 600_000, "label": "D"}])
        self.assertEqual(actual["intervals"],
                         [{"startUs": 400_000, "endUs": 600_000, "mouthId": "open"}])
        self.cli("validate", "--analysis", analysis)
        self.save_wav(7)
        self.assertIn("stale", self.cli("validate", "--analysis", analysis, exit_code=1))

    def test_mfa_maps_phones_and_reports_labels_without_a_mapping(self):
        project = Project.read(self.manifest)
        events = mfa_events({"tiers": {"phones": {"type": "interval", "entries": [
            [0.0, 0.1, "sil"], [0.1, 0.2, "a"], [0.2, 0.3, "?"]
        ]}}})
        intervals, source_cues, unmapped = map_events(events, project, {"a": "open"}, "mfa")
        self.assertEqual([interval.mouth for interval in intervals], ["rest", "open", "rest"])
        self.assertEqual([cue["label"] for cue in source_cues], ["sil", "a", "?"])
        self.assertEqual(unmapped, ["?"])
        with self.assertRaisesRegex(ValueError, "missing Rhubarb"):
            map_events(rhubarb_events({"mouthCues": [
                {"start": 0.0, "end": 0.1, "value": "H"}
            ]}), project, {}, "rhubarb")

        result = self.root / "phones.json"
        analysis = self.root / "normalized.json"
        mapping = self.root / "phones-map.json"
        write_json(result, {"tiers": {"phones": {"type": "interval", "entries": events}}})
        write_json(mapping, {"a": "open"})
        self.cli("analyze", "--backend", "mfa", "--input-result", result,
                 "--mapping", mapping, "--out", analysis)
        result = read_json(analysis)
        self.assertEqual(result["unmappedLabels"], ["?"])
        self.assertEqual(result["provider"], {"source": "import"})
        self.assertEqual(result["sourceCues"], source_cues)

    def test_real_rhubarb_keeps_the_authored_override_in_export(self):
        rhubarb = os.getenv("AY_LIP_SYNC_TEST_RHUBARB")
        speech = os.getenv("AY_LIP_SYNC_TEST_DIALOGUE")
        if not rhubarb or not speech:
            self.skipTest("set AY_LIP_SYNC_TEST_RHUBARB and AY_LIP_SYNC_TEST_DIALOGUE")
        shutil.copyfile(speech, self.audio)
        self.document["audio"] = {"path": "source.wav"}
        self.document["overrides"] = [{"startUs": 0, "endUs": 100_000, "mouthId": "rest"}]
        write_json(self.manifest, self.document)
        mapping = self.root / "mapping.json"
        write_json(mapping, {label: "rest" if label == "X" else "open" for label in "ABCDEFGHX"})
        analysis = self.root / "analysis.json"
        self.cli("analyze", "--out", analysis, "--mapping", mapping, "--executable", rhubarb)
        result = read_json(analysis)
        self.assertTrue(any(row["mouthId"] == "open" for row in result["intervals"]))
        self.assertEqual(len(result["sourceCues"]), len(result["intervals"]))
        bundle = self.root / "bundle"
        self.cli("export", "--out", bundle, "--analysis", analysis, "--format", "json")
        track = read_json(bundle / "lip-sync.json")
        self.assertEqual(track["audio"]["pcmSha256"], result["audio"]["pcmSha256"])
        self.assertEqual(track["intervals"][0]["mouthId"], "rest")
        self.assertGreaterEqual(track["intervals"][0]["endUs"], 100_000)

    def test_mfa_pretokenized_transcript_uses_the_dictionary_command(self):
        mapping = self.root / "phones-map.json"
        analysis = self.root / "mfa.json"
        transcript = self.root / "transcript.lab"
        transcript.write_text("一 段 对白", encoding="utf-8")
        write_json(mapping, {"a": "open"})

        def produce_result(command):
            self.assertEqual(command[:2], ["mfa", "align_one_legacy"])
            self.assertEqual(command[3:6], [transcript, "dialect", "model"])
            self.assertIn("--no_tokenization", command)
            write_json(command[6], {"tiers": {"phones": {"type": "IntervalTier",
                                                          "entries": [[0.1, 0.2, "a"]]}}})

        with patch("analysis.run", side_effect=produce_result):
            self.cli("analyze", "--backend", "mfa", "--transcript", transcript,
                     "--dictionary", "dialect", "--acoustic-model", "model",
                     "--mfa-command", "align_one_legacy", "--mfa-pretokenized",
                     "--mapping", mapping, "--out", analysis)
        self.assertEqual(read_json(analysis)["provider"], {
            "source": "process", "command": "align_one_legacy",
            "dictionary": "dialect", "acousticModel": "model", "pretokenized": True,
        })

    def test_mfa_uses_both_stereo_channels_without_changing_exported_audio(self):
        mapping = self.root / "phones-map.json"
        transcript = self.root / "dialogue.lab"
        transcript.write_text("对白", encoding="utf-8")
        write_json(mapping, {"a": "open"})
        for case, pair, expected in (
            ("right-only", b"\x00\x00\x00\x20", b"\x00\x10"),
            ("opposite-polarity", b"\x00\x20\x00\xe0", b"\x00\x20"),
        ):
            with self.subTest(case=case):
                pcm = pair * 12_000
                with wave.open(str(self.audio), "wb") as source:
                    source.setparams((2, 2, 8000, 12000, "NONE", ""))
                    source.writeframes(pcm)

                def produce_result(command):
                    with wave.open(str(command[2]), "rb") as prepared:
                        self.assertEqual(prepared.getnchannels(), 1)
                        self.assertEqual(prepared.getnframes(), 8000)
                        self.assertEqual(prepared.readframes(8000), expected * 8000)
                    write_json(command[6], {"tiers": {"phones": {"type": "IntervalTier",
                                                                  "entries": [[0.1, 0.2, "a"]]}}})

                analysis = self.root / f"{case}.json"
                with patch("analysis.run", side_effect=produce_result):
                    self.cli("analyze", "--backend", "mfa", "--transcript", transcript,
                             "--dictionary", "dialect", "--acoustic-model", "model",
                             "--mapping", mapping, "--out", analysis)
                bundle = self.root / case
                self.cli("export", "--out", bundle, "--analysis", analysis, "--format", "json")
                with wave.open(str(bundle / "dialogue.wav"), "rb") as exported:
                    self.assertEqual(exported.getnchannels(), 2)
                    self.assertEqual(exported.readframes(8000), pcm[4000 * 4:])

    def test_mp4_audio_is_padded_to_the_last_video_frame(self):
        ffmpeg = os.getenv("AY_LIP_SYNC_TEST_FFMPEG")
        ffprobe = os.getenv("AY_LIP_SYNC_TEST_FFPROBE")
        if not ffmpeg or not ffprobe:
            self.skipTest("set AY_LIP_SYNC_TEST_FFMPEG and AY_LIP_SYNC_TEST_FFPROBE")
        self.document["canvas"] = [321, 181]
        write_json(self.manifest, self.document)
        bundle = self.root / "bundle"
        self.cli("export", "--out", bundle, "--format", "mp4", "--fps", "30000/1001",
                 "--ffmpeg", ffmpeg, "--video-encoder",
                 os.getenv("AY_LIP_SYNC_TEST_VIDEO_ENCODER", "libx264"))
        info = subprocess.check_output([
            ffprobe, "-v", "error", "-show_entries", "stream=codec_name,duration,nb_frames,width,height",
            "-of", "json", str(bundle / "mouth.mp4"),
        ])
        video, audio = json.loads(info)["streams"]
        self.assertEqual(video["codec_name"], "h264")
        self.assertEqual(video["nb_frames"], "30")
        self.assertEqual((video["width"], video["height"]), (322, 182))
        self.assertEqual(audio["codec_name"], "aac")
        self.assertAlmostEqual(float(audio["duration"]), float(video["duration"]), delta=0.001)

    def test_fails_before_publication_and_rejects_bad_intervals_and_paths(self):
        bundle = self.root / "bundle"
        self.assertIn("cannot-run-ffmpeg", self.cli("export", "--out", bundle, "--format", "mp4",
                                                   "--ffmpeg", "cannot-run-ffmpeg", exit_code=1))
        self.assertFalse(bundle.exists())
        self.assertEqual(list(self.root.glob(".lip-sync-export-*")), [])
        self.document["overrides"].append({"startUs": 300_000, "endUs": 450_000, "mouthId": "rest"})
        write_json(self.manifest, self.document)
        self.assertIn("non-overlapping", self.cli("validate", exit_code=1))
        self.document["mouths"]["open"]["path"] = "../open.png"
        write_json(self.manifest, self.document)
        self.assertIn("project-relative", self.cli("validate", exit_code=1))
        with self.assertRaisesRegex(ValueError, "denominator"):
            parse_fps("24/0")


if __name__ == "__main__":
    unittest.main()
