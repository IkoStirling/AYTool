"""Create a self-contained mouth-only clip bundle for editorial tools."""

from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
import os
import re

from analysis import run
from core import MAX_DIMENSION, MICROS_PER_SECOND, ceil_div, read_json, write_json


def load_mouth(path):
    from PIL import Image

    try:
        with Image.open(path, formats=["PNG"]) as source:
            if (getattr(source, "is_animated", False) or
                    max(source.size) > MAX_DIMENSION):
                raise ValueError(f"expected a single PNG up to {MAX_DIMENSION} pixels per side: {path}")
            return source.convert("RGBA")
    except Image.DecompressionBombError as error:
        raise ValueError(f"PNG exceeds the supported dimensions: {path}") from error


def mouth_frame(project, mouth_id, source):
    from PIL import Image

    result = Image.new("RGBA", project.canvas)
    pivot_x, pivot_y = project.mouths[mouth_id].pivot
    x = project.anchor[0] - pivot_x
    y = project.anchor[1] - pivot_y
    result.paste(source, (x, y))
    return result


def frames(project, track, assets, folder, fps, count, transparent, matte):
    from PIL import Image

    folder.mkdir()
    with TemporaryDirectory(prefix=".poses-", dir=folder.parent) as temporary:
        poses = Path(temporary)
        rendered = {}
        for index in range(count):
            time_us = index * fps.denominator * MICROS_PER_SECOND // fps.numerator
            mouth_id = track.sample(time_us)
            if mouth_id not in rendered:
                source = load_mouth(assets[mouth_id])
                image = mouth_frame(project, mouth_id, source)
                if not transparent:
                    background = Image.new("RGBA", project.canvas, (*matte, 255))
                    image = Image.alpha_composite(background, image).convert("RGB")
                pose = poses / f"{len(rendered):02d}.png"
                image.save(pose)
                rendered[mouth_id] = pose
            copyfile(rendered[mouth_id], folder / f"frame_{index:08d}.png")


def render(project, args):
    output = args.out.resolve()
    if output.exists() or args.out.is_symlink():
        raise ValueError(f"export output already exists: {args.out}")
    analysis = read_json(args.analysis) if args.analysis else None
    fps = args.fps
    count = project.audio.frame_count_at(fps)
    color = args.background
    if not re.fullmatch(r"[0-9a-fA-F]{6}", color):
        raise ValueError("background must be a six-digit RGB value, e.g. ffffff")
    matte = tuple(bytes.fromhex(color))

    with TemporaryDirectory(prefix=".lip-sync-export-", dir=output.parent) as temporary:
        stage = Path(temporary) / "bundle"
        mouths_folder = stage / "mouths"
        mouths_folder.mkdir(parents=True)
        identity = project.audio.write_clip(stage / "dialogue.wav")
        track = project.track(analysis, identity)
        assets = {}
        mouths = {}
        for mouth_id, mouth in project.mouths.items():
            path = mouths_folder / f"{len(assets):02d}.png"
            copyfile(mouth.path, path)
            load_mouth(path)  # Validate the snapshots that both sampling and consumers use.
            assets[mouth_id] = path
            mouths[mouth_id] = {"path": path.relative_to(stage).as_posix(), "pivot": mouth.pivot}
        media = {}
        if args.format in ("png", "all"):
            frames(project, track, assets, stage / "frames", fps, count, True, matte)
            media["pngPattern"] = "frames/frame_%08d.png"
        if args.format in ("mp4", "all"):
            flattened = Path(temporary) / "video-frames"
            frames(project, track, assets, flattened, fps, count, False, matte)
            video_audio_frames = ceil_div(
                count * fps.denominator * project.audio.sample_rate, fps.numerator)
            padding = video_audio_frames - project.audio.frame_count
            audio_filters = ["-af", f"apad=pad_len={padding}"] if padding else []
            run([args.ffmpeg, "-nostdin", "-v", "error", "-n", "-framerate", str(fps),
                 "-start_number", "0", "-i", "video-frames/frame_%08d.png", "-i",
                 "bundle/dialogue.wav", "-vf", f"pad=ceil(iw/2)*2:ceil(ih/2)*2:color=0x{color}",
                 "-c:v", args.video_encoder, "-pix_fmt", "yuv420p", "-c:a", "aac",
                 *audio_filters, "-movflags", "+faststart", "bundle/mouth.mp4"],
                cwd=temporary)
            media["videoPath"] = "mouth.mp4"

        write_json(stage / "lip-sync.json", {
            "format": "AliyatLipSyncTrack", "schemaVersion": 1, "timeUnit": "us",
            "audio": {**identity, "path": "dialogue.wav"}, "durationUs": project.audio.duration_us,
            "canvas": project.canvas, "anchor": project.anchor, "restMouthId": project.rest,
            "mouths": mouths, "intervals": [interval.record() for interval in track.intervals],
            "fps": {"numerator": fps.numerator, "denominator": fps.denominator},
            "frameCount": count, "media": media,
        })
        if output.exists() or output.is_symlink():
            raise ValueError(f"export output already exists: {output}")
        os.rename(stage, output)
