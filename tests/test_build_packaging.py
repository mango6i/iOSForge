import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from iosforge.ipa import copy_exported_ipa


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = '[project]\nname="BuildFixture"\nkind="hybrid"\nminimum_ios="15.0"\n'


class BuildPackagingTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.output = self.root / "dist"
        self.env = os.environ | {"PYTHONPATH": str(ROOT)}
        (self.root / "iosforge.toml").write_text(MANIFEST, encoding="utf-8")

    def cli(self, *args):
        return subprocess.run(
            [sys.executable, "-m", "iosforge", *args],
            cwd=self.root,
            env=self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def plugin_project(self):
        project = self.root / "sources" / "Example"
        project.mkdir(parents=True)
        (project / "Makefile").write_text(
            "# THEOS fixture\npackage:\n\t@touch make-was-run\n",
            encoding="utf-8",
        )
        theos = self.root / "theos"
        preferences = theos / "sdks/iPhoneOS16.5.sdk/System/Library/PrivateFrameworks/Preferences.framework"
        preferences.mkdir(parents=True)
        (preferences / "Preferences.tbd").touch()
        self.env["THEOS"] = str(theos)
        return project

    def test_control_crlf_fails_before_make_and_leaves_source_untouched(self):
        project = self.plugin_project()
        data = b"Package: com.example.test\r\nName: Example\r\n"
        control = project / "control"
        control.write_bytes(data)
        result = self.cli("--source-dir", "sources/Example", "build-deb")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("CRLF", result.stderr)
        self.assertIn("Unix LF", result.stderr)
        self.assertFalse((project / "make-was-run").exists())
        self.assertEqual(control.read_bytes(), data)

    @unittest.skipUnless((shutil.which("gmake") or shutil.which("make")) and shutil.which("dpkg-deb"), "requires make and dpkg-deb")
    def test_control_lf_builds_a_deb_through_the_cli(self):
        project = self.plugin_project()
        control = b"Package: iosforge-test\nVersion: 1.0\nArchitecture: all\nMaintainer: Test <test@example.invalid>\nDescription: Fixture\n"
        (project / "control").write_bytes(control)
        (project / "Makefile").write_text(
            "# THEOS fixture\npackage:\n"
            "\t@mkdir -p stage/DEBIAN packages\n"
            "\t@cp control stage/DEBIAN/control\n"
            "\t@dpkg-deb --build stage packages/iosforge-test.deb\n",
            encoding="utf-8",
        )
        result = self.cli("--source-dir", "sources/Example", "build-deb")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        package = self.output / "iosforge-test.deb"
        self.assertEqual(
            subprocess.check_output(["dpkg-deb", "--field", package, "Package"], text=True).strip(),
            "iosforge-test",
        )
        self.assertEqual((project / "control").read_bytes(), control)

    def test_signed_build_cli_rejects_multiple_exports_and_keeps_old_ipa(self):
        (self.root / "App.xcodeproj").mkdir()
        (self.root / "ExportOptions.plist").touch()
        commands = self.root / "bin"
        commands.mkdir()
        if os.name == "nt":
            xcodebuild = commands / "xcodebuild.cmd"
            xcodebuild.write_text(
                '@echo off\nif not "%~1"=="-exportArchive" exit /b 0\n'
                'mkdir "%~7"\necho new>"%~7\\App.ipa"\necho other>"%~7\\Other.ipa"\n',
                encoding="utf-8",
            )
        else:
            xcodebuild = commands / "xcodebuild"
            xcodebuild.write_text(
                '#!/bin/sh\nset -eu\n'
                'if [ "$1" = "-exportArchive" ]; then\n'
                '  while [ "$1" != "-exportPath" ]; do shift; done\n'
                '  mkdir -p "$2"\n'
                '  printf new > "$2/App.ipa"\n'
                '  printf other > "$2/Other.ipa"\n'
                'fi\n',
                encoding="utf-8",
            )
        xcodebuild.chmod(0o755)
        self.env["PATH"] = str(commands) + os.pathsep + self.env["PATH"]
        self.output.mkdir()
        (self.output / "App.ipa").write_bytes(b"previous IPA")
        result = self.cli("build-app", "--project", "App.xcodeproj", "--scheme", "App", "--export-options", "ExportOptions.plist")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("Expected exactly one exported .ipa", result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ["App.ipa"])
        self.assertEqual((self.output / "App.ipa").read_bytes(), b"previous IPA")

    def test_signed_export_replaces_only_after_copy_and_verification(self):
        export = self.root / "export"
        export.mkdir()
        (export / "App.ipa").write_bytes(b"new IPA")
        self.output.mkdir()
        destination = self.output / "App.ipa"
        destination.write_bytes(b"old IPA")

        def fail_copy(source, temporary):
            Path(temporary).write_bytes(b"partial")
            raise OSError("disk full")

        with patch("iosforge.ipa.shutil.copy2", side_effect=fail_copy):
            with self.assertRaisesRegex(OSError, "disk full"):
                copy_exported_ipa(export, self.output)

        def reject(temporary):
            self.assertEqual(temporary.read_bytes(), b"new IPA")
            self.assertEqual(destination.read_bytes(), b"old IPA")
            raise ValueError("wrong Bundle ID")

        with self.assertRaisesRegex(ValueError, "wrong Bundle ID"):
            copy_exported_ipa(export, self.output, verify=reject)
        self.assertEqual(list(self.output.iterdir()), [destination])
        self.assertEqual(destination.read_bytes(), b"old IPA")
        self.assertEqual(copy_exported_ipa(export, self.output), destination)
        self.assertEqual(destination.read_bytes(), b"new IPA")
