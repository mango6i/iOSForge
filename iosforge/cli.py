from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys

from .app import build_app
from .dependencies import prepare_app, prepare_custom
from .discovery import plugin_manifest, scoped_manifest
from .ipa import package_ipa
from .manifest import Manifest, ManifestError
from .plugin import build_all, build_deb, build_plugin
from .process import BuildError
from .source_parts import restore_sources


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(prog="iosforge", description="Build iOS 15+ plugins and IPAs")
    root.add_argument("--manifest", type=Path, default=Path("iosforge.toml"))
    root.add_argument("--source-dir", default="", help="only discover projects inside this repository directory")
    commands = root.add_subparsers(dest="command", required=True)

    commands.add_parser("validate", help="validate iosforge.toml and referenced paths")

    plugin = commands.add_parser(
        "build-dylib",
        aliases=["build-plugin"],
        help="build a Theos/Logos plugin and extract its .dylib",
    )
    plugin.add_argument("--output-dir", type=Path, default=Path("dist"))

    deb = commands.add_parser("build-deb", help="build a Theos/Logos plugin into a .deb package")
    deb.add_argument("--output-dir", type=Path, default=Path("dist"))
    both = commands.add_parser("build-tweak", help="build a Theos project once and output both dylib and deb")
    both.add_argument("--output-dir", type=Path, default=Path("dist"))

    app = commands.add_parser("build-app", help="archive and export an Xcode app into an IPA")
    app.add_argument("--project", type=Path, help="override [app].project")
    app.add_argument("--scheme", help="override [app].scheme")
    app.add_argument("--bundle-id", default="", help="override the IPA bundle identifier; empty keeps the project default")
    app.add_argument("--unsigned", action="store_true", help="package an unsigned IPA without Apple certificates or export options")
    app.add_argument("--export-options", type=Path, help="required only for signed export")
    app.add_argument("--output-dir", type=Path, default=Path("dist"))

    ipa = commands.add_parser("package-ipa", help="package an existing .app directory as an IPA")
    ipa.add_argument("--app-path", type=Path, required=True)
    ipa.add_argument("--output", type=Path, required=True)
    return root


def report_outputs(paths: list[Path], output_dir: Path) -> None:
    """Pass only this command's products to the publish step in the same job."""
    if os.environ.get("GITHUB_JOB") in {"build-plugin", "build-ipa"} and os.environ.get("GITHUB_ENV"):
        if not paths or any(path.parent.resolve() != output_dir.resolve() for path in paths):
            raise BuildError("本次构建没有生成有效的输出文件。")
        names = json.dumps([path.name for path in paths], ensure_ascii=True)
        with Path(os.environ["GITHUB_ENV"]).open("a", encoding="utf-8") as env:
            env.write(f"IOSFORGE_OUTPUT_FILES={names}\n")
    for path in paths:
        print(f"Created {path}")


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        if args.command == "package-ipa":
            print(f"Created {package_ipa(args.app_path, args.output)}")
            return 0

        manifest = Manifest.load(args.manifest)
        restore_sources(manifest.path.parent, args.source_dir)
        manifest = scoped_manifest(manifest, args.source_dir)
        if args.command.startswith("build-"):
            prepare_custom(manifest)
        if args.command == "build-app":
            manifest = prepare_app(manifest, args.project, args.scheme)
        elif args.command in {"build-dylib", "build-plugin", "build-deb", "build-tweak"}:
            manifest = plugin_manifest(manifest)
        errors = manifest.validate()
        if errors:
            for error in errors:
                print(f"error: {error}", file=sys.stderr)
            return 2
        if args.command == "validate":
            print(f"OK: {manifest.name} targets iOS {manifest.minimum_ios}")
            return 0
        elif args.command in {"build-dylib", "build-plugin"}:
            outputs = build_plugin(manifest, args.output_dir)
        elif args.command == "build-deb":
            outputs = build_deb(manifest, args.output_dir)
        elif args.command == "build-tweak":
            outputs = build_all(manifest, args.output_dir)
        elif args.command == "build-app":
            export_options = args.export_options.resolve() if args.export_options else None
            outputs = build_app(manifest, args.output_dir, export_options, unsigned=args.unsigned, bundle_id=args.bundle_id)
        else:
            raise BuildError(f"Unknown command: {args.command}")
        report_outputs(outputs, args.output_dir)
        return 0
    except (ManifestError, BuildError, ValueError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
