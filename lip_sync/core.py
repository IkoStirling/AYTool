"""Clip-local mouth timing and source-audio identity for offline lip sync."""

from bisect import bisect_right
from dataclasses import dataclass
from fractions import Fraction
from hashlib import sha256
from pathlib import Path
import json
import re
import struct
import wave


MICROS_PER_SECOND = 1_000_000
MAX_INTERVALS = 100_000
MAX_DIMENSION = 8192


def read_json(path):
    def unique_keys(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"duplicate JSON key: {key}")
            result[key] = value
        return result

    with path.open(encoding="utf-8-sig") as source:
        return json.load(source, object_pairs_hook=unique_keys)


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def versioned(document, expected):
    if document["format"] != expected or integer(document["schemaVersion"], "schemaVersion") != 1:
        raise ValueError(f"expected {expected} schemaVersion 1")


def integer(value, name, low=0, high=None):
    if type(value) is not int or value < low or (high is not None and value > high):
        raise ValueError(f"invalid {name}: {value!r}")
    return value


def pair(value, name, low=-MAX_DIMENSION, high=MAX_DIMENSION):
    if not isinstance(value, list) or len(value) != 2:
        raise ValueError(f"{name} must be an array of two integers")
    return tuple(integer(item, name, low, high) for item in value)


def asset_path(root, value, suffix):
    if not isinstance(value, str):
        raise ValueError("asset path must be a string")
    if ("\\" in value or ":" in value or
            any(part in ("", ".", "..") for part in value.split("/"))):
        raise ValueError(f"expected a portable project-relative asset path: {value}")
    path = (root / value).resolve()
    if not path.is_relative_to(root) or path.suffix.lower() != suffix or not path.is_file():
        raise ValueError(f"missing or invalid {suffix} asset: {value}")
    return path


def ceil_div(numerator, denominator):
    return -(-numerator // denominator)


def parse_fps(text):
    if not isinstance(text, str) or not re.fullmatch(r"[0-9]{1,9}(?:/[0-9]{1,9})?", text):
        raise ValueError("fps must be an integer or fraction such as 30000/1001")
    try:
        fps = Fraction(text)
    except ZeroDivisionError as error:
        raise ValueError("fps denominator must be positive") from error
    if not 1 <= fps <= 120:
        raise ValueError("fps must be between 1 and 120")
    return fps


@dataclass(frozen=True, slots=True)
class Interval:
    start_us: int
    end_us: int
    mouth: str

    def record(self):
        return {"startUs": self.start_us, "endUs": self.end_us, "mouthId": self.mouth}


def parse_intervals(rows, duration_us, mouths):
    if not isinstance(rows, list) or len(rows) > MAX_INTERVALS:
        raise ValueError(f"intervals must be an array with at most {MAX_INTERVALS} entries")
    intervals = []
    for row in rows:
        start = integer(row["startUs"], "startUs", 0, duration_us - 1)
        end = integer(row["endUs"], "endUs", start + 1, duration_us)
        if row["mouthId"] not in mouths:
            raise ValueError(f"unknown mouth ID: {row['mouthId']}")
        if intervals and intervals[-1].end_us > start:
            raise ValueError("intervals must be ordered and non-overlapping")
        intervals.append(Interval(start, end, row["mouthId"]))
    return tuple(intervals)


class MouthTrack:
    """Samples half-open ranges. Gaps and out-of-clip positions use rest."""

    def __init__(self, intervals, rest):
        self.intervals = tuple(intervals)
        self.rest = rest
        self._starts = tuple(interval.start_us for interval in self.intervals)

    def sample(self, time_us):
        index = bisect_right(self._starts, time_us) - 1
        if index >= 0 and time_us < self.intervals[index].end_us:
            return self.intervals[index].mouth
        return self.rest


def resolve_track(duration_us, automatic, overrides, rest):
    generated = MouthTrack(automatic, rest)
    manual = MouthTrack(overrides, None)
    boundaries = {0, duration_us}
    for interval in (*automatic, *overrides):
        boundaries.update((interval.start_us, interval.end_us))
    boundaries = sorted(boundaries)
    resolved = []
    for start, end in zip(boundaries, boundaries[1:]):
        mouth = manual.sample(start)
        if mouth is None:
            mouth = generated.sample(start)
        if resolved and mouth == resolved[-1].mouth:
            start = resolved.pop().start_us
        resolved.append(Interval(start, end, mouth))
    return MouthTrack(resolved, rest)


@dataclass(frozen=True, slots=True)
class AudioClip:
    path: Path
    start_frame: int
    frame_count: int
    sample_rate: int
    channels: int

    @classmethod
    def read(cls, root, data):
        path = asset_path(root, data["path"], ".wav")
        with wave.open(str(path), "rb") as audio:
            if audio.getsampwidth() != 2 or audio.getnchannels() not in (1, 2):
                raise ValueError("audio must be mono or stereo PCM16 WAV")
            total_frames = audio.getnframes()
            start = integer(data.get("sourceStartFrame", 0), "sourceStartFrame", 0, total_frames - 1)
            count = integer(data.get("sourceFrameCount", total_frames - start),
                            "sourceFrameCount", 1, total_frames - start)
            rate = integer(audio.getframerate(), "WAV sample rate", 1)
            return cls(path, start, count, rate, audio.getnchannels())

    @property
    def duration_us(self):
        return ceil_div(self.frame_count * MICROS_PER_SECOND, self.sample_rate)

    def frame_count_at(self, fps):
        return ceil_div(self.frame_count * fps.numerator, self.sample_rate * fps.denominator)

    def snapshot(self, target=None):
        """Fingerprint the original PCM while optionally writing a WAV."""
        digest = sha256()
        mix_to_mono = (target is not None and self.channels == 2 and target.getnchannels() == 1)
        with wave.open(str(self.path), "rb") as audio:
            if (audio.getsampwidth(), audio.getnchannels(), audio.getframerate()) != (
                    2, self.channels, self.sample_rate):
                raise ValueError("source audio format changed while reading")
            audio.setpos(self.start_frame)
            remaining = self.frame_count
            while remaining:
                count = min(remaining, 65_536)
                block = audio.readframes(count)
                if len(block) != count * self.channels * 2:
                    raise ValueError("source WAV is truncated in the selected region")
                digest.update(block)
                if target is not None:
                    if mix_to_mono:
                        pairs = struct.iter_unpack("<hh", block)
                        block = struct.pack(f"<{count}h", *((left + right) // 2 for left, right in pairs))
                    target.writeframesraw(block)
                remaining -= count
        return {"sourceStartFrame": self.start_frame, "sourceFrameCount": self.frame_count,
                "sampleRate": self.sample_rate, "channels": self.channels,
                "pcmSha256": digest.hexdigest()}

    def write_clip(self, path, *, mono=False):
        channels = 1 if mono else self.channels
        with wave.open(str(path), "wb") as target:
            target.setparams((channels, 2, self.sample_rate, self.frame_count, "NONE", ""))
            return self.snapshot(target)


@dataclass(frozen=True, slots=True)
class MouthImage:
    path: Path
    pivot: tuple[int, int]


@dataclass(frozen=True, slots=True)
class Project:
    audio: AudioClip
    canvas: tuple[int, int]
    anchor: tuple[int, int]
    rest: str
    mouths: dict[str, MouthImage]
    overrides: tuple[Interval, ...]

    @classmethod
    def read(cls, manifest):
        document = read_json(manifest)
        versioned(document, "AliyatLipSyncProject")
        root = manifest.resolve().parent
        audio = AudioClip.read(root, document["audio"])
        canvas = pair(document["canvas"], "canvas", 1)
        anchor = pair(document["anchor"], "anchor")
        if not isinstance(document["mouths"], dict) or not 1 <= len(document["mouths"]) <= 32:
            raise ValueError("mouths must be an object with 1 to 32 entries")
        mouths = {}
        for mouth_id, entry in document["mouths"].items():
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", mouth_id):
                raise ValueError(f"invalid mouth ID: {mouth_id}")
            mouths[mouth_id] = MouthImage(asset_path(root, entry["path"], ".png"),
                                          pair(entry["pivot"], "pivot"))
        rest = document["restMouthId"]
        if rest not in mouths:
            raise ValueError("restMouthId must reference an existing mouth")
        overrides = parse_intervals(document.get("overrides", []), audio.duration_us, mouths)
        return cls(audio, canvas, anchor, rest, mouths, overrides)

    def track(self, analysis, identity):
        automatic = ()
        if analysis is not None:
            versioned(analysis, "AliyatLipSyncAnalysis")
            if analysis["audio"] != identity:
                raise ValueError("analysis is stale for the selected source audio region")
            automatic = parse_intervals(analysis["intervals"], self.audio.duration_us, self.mouths)
        return resolve_track(self.audio.duration_us, automatic, self.overrides, self.rest)
