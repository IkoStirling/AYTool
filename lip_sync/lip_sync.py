"""AYTool offline lip-sync commands. Run with Python 3.11 or newer."""

from argparse import ArgumentParser, ArgumentTypeError
from decimal import DecimalException
from pathlib import Path
import sys
import wave

from analysis import analyze
from core import Project, parse_fps, read_json
from export import load_mouth, render


def fps_arg(text):
    try:
        return parse_fps(text)
    except ValueError as error:
        raise ArgumentTypeError(str(error)) from error


def main(argv=None):
    parser = ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    analyze_parser = commands.add_parser("analyze", help="generate mouth intervals from a WAV clip")
    analyze_parser.add_argument("--project", type=Path, required=True)
    analyze_parser.add_argument("--backend", choices=("rhubarb", "mfa"), default="rhubarb")
    analyzer_source = analyze_parser.add_mutually_exclusive_group()
    analyzer_source.add_argument("--executable", help="absolute path or command name of the analyzer")
    analyzer_source.add_argument("--input-result", type=Path,
                                 help="import a backend JSON already aligned to the selected WAV region")
    analyze_parser.add_argument("--mapping", type=Path, required=True)
    analyze_parser.add_argument("--transcript", type=Path)
    analyze_parser.add_argument("--recognizer", choices=("phonetic", "pocketSphinx"), default="phonetic")
    analyze_parser.add_argument("--dictionary")
    analyze_parser.add_argument("--acoustic-model")
    analyze_parser.add_argument("--mfa-command", choices=("align_one", "align_one_legacy"),
                                default="align_one")
    analyze_parser.add_argument("--mfa-pretokenized", action="store_true",
                                 help="pass whitespace-separated dictionary words directly to MFA")
    analyze_parser.add_argument("--out", type=Path, required=True)

    validate = commands.add_parser("validate", help="validate project and optional analysis")
    validate.add_argument("--project", type=Path, required=True)
    validate.add_argument("--analysis", type=Path)

    exporter = commands.add_parser("export", help="publish a portable mouth clip bundle")
    exporter.add_argument("--project", type=Path, required=True)
    exporter.add_argument("--analysis", type=Path)
    exporter.add_argument("--out", type=Path, required=True, help="new bundle directory")
    exporter.add_argument("--fps", type=fps_arg, default="24")
    exporter.add_argument("--format", choices=("json", "png", "mp4", "all"), default="png")
    exporter.add_argument("--ffmpeg", default="ffmpeg", help="absolute path or command name of FFmpeg")
    exporter.add_argument("--video-encoder", default="libx264")
    exporter.add_argument("--background", default="000000", help="video matte, six RGB hex digits")

    args = parser.parse_args(argv)
    try:
        project = Project.read(args.project)
        if args.command == "analyze":
            analyze(project, args)
            print(args.out)
        elif args.command == "export":
            render(project, args)
            print(args.out)
        else:
            for mouth in project.mouths.values():
                load_mouth(mouth.path)
            analysis = read_json(args.analysis) if args.analysis else None
            track = project.track(analysis, project.audio.snapshot())
            print(f"{project.audio.duration_us} us, {len(track.intervals)} resolved intervals")
    except (OSError, EOFError, wave.Error, ValueError, KeyError, TypeError, DecimalException) as error:
        print(f"lip_sync: {error}", file=sys.stderr)
        return 1
    except ImportError as error:
        print(f"lip_sync: {error}; install Pillow for PNG validation and export", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
