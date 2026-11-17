"""Translate external recognizer results into the shared mouth track format."""

from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import struct
import subprocess
import wave

from core import MICROS_PER_SECOND, parse_intervals, read_json, write_json


def run(command, **options):
    try:
        subprocess.run([str(arg) for arg in command], check=True, **options)
    except FileNotFoundError as error:
        raise ValueError(f"cannot find executable: {command[0]}") from error
    except subprocess.CalledProcessError as error:
        raise ValueError(f"{command[0]} exited with status {error.returncode}") from error


def seconds_to_us(value):
    if type(value) not in (int, float):
        raise ValueError("analyzer times must be numeric seconds")
    seconds = Decimal(str(value))
    if not seconds.is_finite() or seconds < 0:
        raise ValueError(f"invalid analyzer timestamp: {value}")
    return int((seconds * MICROS_PER_SECOND).to_integral_value(rounding=ROUND_HALF_UP))


def rhubarb_events(raw):
    return [(cue["start"], cue["end"], cue["value"]) for cue in raw["mouthCues"]]


def mfa_events(raw):
    tiers = [tier for name, tier in raw["tiers"].items()
             if name == "phones" or name.endswith(" - phones")]
    # MFA's single-file command uses PraatIO's IntervalTier label.
    if len(tiers) != 1 or tiers[0]["type"] not in ("interval", "IntervalTier"):
        raise ValueError("MFA result must contain one speaker phone interval tier")
    return tiers[0]["entries"]


def map_events(events, project, mapping, backend):
    if not isinstance(mapping, dict) or any(mouth not in project.mouths for mouth in mapping.values()):
        raise ValueError("mapping must map backend labels to known mouth IDs")
    rows = []
    source_cues = []
    unmapped = set()
    previous_end = 0
    for start, end, label in events:
        start_us, end_us = seconds_to_us(start), seconds_to_us(end)
        if (start_us < previous_end or end_us < start_us or
                end_us > project.audio.duration_us + 20_000):
            raise ValueError("analyzer returned overlapping, unordered or out-of-clip intervals")
        previous_end = end_us
        end_us = min(end_us, project.audio.duration_us)
        if end_us <= start_us:
            continue
        if not isinstance(label, str):
            raise ValueError("analyzer label must be a string")
        if label in mapping:
            mouth = mapping[label]
        elif backend == "mfa" and label in ("", "sil", "sp", "spn", "<eps>"):
            mouth = project.rest
        else:
            unmapped.add(label)
            mouth = project.rest
        source_cues.append({"startUs": start_us, "endUs": end_us, "label": label})
        rows.append({"startUs": start_us, "endUs": end_us, "mouthId": mouth})
    if backend == "rhubarb" and unmapped:
        raise ValueError(f"missing Rhubarb mouth mapping: {', '.join(sorted(unmapped))}")
    return parse_intervals(rows, project.audio.duration_us, project.mouths), source_cues, sorted(unmapped)


def mfa_mono(stereo, mono):
    # Work from the same PCM snapshot used for the analysis identity.
    left_energy = right_energy = mixed_energy = 0
    with wave.open(str(stereo), "rb") as source:
        def write_mono(channel=None):
            nonlocal left_energy, right_energy, mixed_energy
            source.rewind()
            with wave.open(str(mono), "wb") as target:
                target.setparams((1, 2, source.getframerate(), source.getnframes(), "NONE", ""))
                while block := source.readframes(65_536):
                    pairs = struct.iter_unpack("<hh", block)
                    if channel is not None:
                        samples = [pair[channel] for pair in pairs]
                    else:
                        samples = []
                        for left, right in pairs:
                            mixed = (left + right) // 2
                            left_energy += left * left
                            right_energy += right * right
                            mixed_energy += mixed * mixed
                            samples.append(mixed)
                    target.writeframesraw(struct.pack(f"<{len(samples)}h", *samples))

        write_mono()
        # A strong phase cancellation can erase dialogue that is audible in stereo.
        if mixed_energy * 10 < max(left_energy, right_energy):
            write_mono(0 if left_energy >= right_energy else 1)


def analyze(project, args):
    mapping = read_json(args.mapping)
    output = args.out.resolve()
    if output.exists() or args.out.is_symlink():
        raise ValueError(f"analysis output already exists: {args.out}")
    transcript = args.transcript.resolve(strict=True) if args.transcript else None
    if transcript is not None and not transcript.read_text(encoding="utf-8-sig").strip():
        raise ValueError("transcript must contain dialogue")
    if args.input_result is None and args.backend == "mfa" and not (
            transcript and args.dictionary and args.acoustic_model):
        raise ValueError("MFA requires --transcript, --dictionary and --acoustic-model")
    with TemporaryDirectory(prefix=".lip-sync-analysis-", dir=output.parent) as temporary:
        folder = Path(temporary)
        wav, result = folder / "clip.wav", folder / "result.json"
        if args.input_result is None:
            identity = project.audio.write_clip(wav)
            if args.backend == "mfa" and project.audio.channels == 2:
                mono = folder / "mono.wav"
                mfa_mono(wav, mono)
                wav = mono
        else:
            identity = project.audio.snapshot()
        if args.input_result is not None:
            result = args.input_result
        elif args.backend == "rhubarb":
            command = [args.executable or "rhubarb", "-r", args.recognizer, "-f", "json",
                       "--extendedShapes", "GHX", "-o", result]
            if transcript is not None:
                command.extend(["--dialogFile", transcript])
            run([*command, wav])
        else:
            tokenization = ["--no_tokenization"] if args.mfa_pretokenized else []
            run([args.executable or "mfa", args.mfa_command, wav, transcript,
                 args.dictionary, args.acoustic_model, result,
                 "--output_format", "json", "--temporary_directory", folder / "mfa", *tokenization])
        read_events = rhubarb_events if args.backend == "rhubarb" else mfa_events
        events = read_events(read_json(result))
        if not events:
            raise ValueError("analyzer produced no intervals")
        intervals, source_cues, unmapped = map_events(events, project, mapping, args.backend)
        normalized = folder / "analysis.json"
        if args.input_result is not None:
            provider = {"source": "import"}
        elif args.backend == "rhubarb":
            provider = {"source": "process", "recognizer": args.recognizer}
        else:
            provider = {"source": "process", "command": args.mfa_command,
                        "dictionary": Path(args.dictionary).name,
                        "acousticModel": Path(args.acoustic_model).name,
                        "pretokenized": args.mfa_pretokenized}
        write_json(normalized, {
            "format": "AliyatLipSyncAnalysis", "schemaVersion": 1, "audio": identity,
            "backend": args.backend, "provider": provider, "sourceCues": source_cues,
            "unmappedLabels": unmapped,
            "intervals": [interval.record() for interval in intervals],
        })
        # Publish a complete file without replacing the output of a concurrent job.
        if os.name == "nt":
            os.rename(normalized, output)
        else:
            os.link(normalized, output)
