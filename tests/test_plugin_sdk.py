from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from iosforge.plugin import patched_sdk, _build_package, _copy_outputs
from iosforge.process import BuildError
from iosforge.discovery import candidates


class PatchedSDKTests(unittest.TestCase):
    def test_only_one_new_nonempty_package_is_accepted(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "Makefile").touch()
            packages = root / "packages"
            packages.mkdir()
            (packages / "older.deb").write_bytes(b"old")
            manifest = SimpleNamespace(theos_project_dir=root, theos_root=root, minimum_ios="15.0",
                                       theos_archs=("arm64",), package_scheme="rootless")
            with patch("iosforge.plugin.patched_sdk", return_value=("16.5", root)), \
                 patch("iosforge.plugin.shutil.which", return_value="gmake"), \
                 patch("iosforge.plugin.run") as run:
                with self.assertRaisesRegex(BuildError, "新的 .deb"):
                    _build_package(manifest)
                run.side_effect = lambda *args, **kw: (packages / "empty.deb").touch()
                with self.assertRaisesRegex(BuildError, "为空"):
                    _build_package(manifest)

                def mixed(*args, **kwargs):
                    for name in ("A.deb", "B.deb"):
                        (packages / name).write_bytes(b"new")

                run.side_effect = mixed
                with self.assertRaisesRegex(BuildError, "A.deb.*B.deb"):
                    _build_package(manifest)

    def test_copy_errors_do_not_overwrite_previous_outputs(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            out = root / "dist"
            out.mkdir()
            files = [root / "Current.deb", root / "Plugin.dylib"]
            for path in files:
                path.write_bytes(b"new")
                (out / path.name).write_bytes(b"old")

            def copy(source, destination):
                destination.write_bytes(b"partial")
                if source.suffix == ".dylib":
                    raise OSError("disk full")

            with patch("iosforge.plugin.shutil.copy2", side_effect=copy):
                with self.assertRaisesRegex(OSError, "disk full"):
                    _copy_outputs(files, out)
            self.assertEqual(sorted(p.read_bytes() for p in out.iterdir()), [b"old", b"old"])
            import os
            replace = os.replace

            def locked(source, destination):
                if destination.suffix == ".dylib":
                    raise PermissionError("locked")
                replace(source, destination)

            with patch("iosforge.plugin.os.replace", side_effect=locked):
                with self.assertRaisesRegex(PermissionError, "locked"):
                    _copy_outputs(files, out)
                self.assertEqual(sorted(p.read_bytes() for p in out.iterdir()), [b"old", b"old"])
                (out / files[0].name).unlink()
                with self.assertRaisesRegex(PermissionError, "locked"):
                    _copy_outputs(files, out)
                self.assertEqual([p.name for p in out.iterdir()], ["Plugin.dylib"])
            with self.assertRaisesRegex(BuildError, "同名"):
                _copy_outputs([files[1], root / "plugin.dylib"], out)
            self.assertEqual([p.read_bytes() for p in _copy_outputs(files, out)], [b"new", b"new"])

    def test_preference_subproject_belongs_to_theos_parent(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'Makefile').write_text('include $(THEOS)/makefiles/common.mk\nSUBPROJECTS += preferences\n')
            (root / 'preferences').mkdir()
            (root / 'preferences/Makefile').write_text('include $(THEOS)/makefiles/common.mk\n')
            self.assertEqual(candidates(root)[0], [root.resolve()])

    def test_sibling_theos_projects_are_still_distinct(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for name in ['One', 'Two']:
                (root / name).mkdir()
                (root / name / 'Makefile').write_text('include $(THEOS)/makefiles/common.mk\n')
            self.assertEqual(set(candidates(root)[0]), {root.resolve() / 'One', root.resolve() / 'Two'})

    def test_only_patched_sdk_is_selected_not_newer_stock_sdk(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            for version in ["15.6", "16.5", "18.5"]:
                path = root / f"sdks/iPhoneOS{version}.sdk/System/Library/PrivateFrameworks/Preferences.framework"
                path.mkdir(parents=True)
                if version != "18.5":
                    (path / "Preferences.tbd").touch()
            version, path = patched_sdk(root)
            self.assertEqual(version, "16.5")
            self.assertEqual(path.name, "iPhoneOS16.5.sdk")

    def test_missing_private_framework_is_actionable(self):
        with TemporaryDirectory() as folder:
            with self.assertRaisesRegex(BuildError, "Preferences.framework"):
                patched_sdk(Path(folder))

    def test_same_sdk_is_forced_for_compiling_linking_and_subprojects(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'Makefile').touch()
            sdk = root / 'sdks/iPhoneOS16.5.sdk'
            stub = sdk / 'System/Library/PrivateFrameworks/Preferences.framework/Preferences.tbd'
            stub.parent.mkdir(parents=True)
            stub.touch()
            manifest = SimpleNamespace(theos_project_dir=root, theos_root=root, minimum_ios='15.0', theos_archs=('arm64','arm64e'), package_scheme='rootless')
            commands = []
            def build(command, **kwargs):
                commands.append(command)
                (root / 'packages').mkdir()
                (root / 'packages/Actual.deb').write_bytes(b'package')
            with patch('iosforge.plugin.run', side_effect=build), patch('iosforge.plugin.shutil.which', return_value='gmake'):
                _build_package(manifest)
            self.assertIn('TARGET=iphone:clang:16.5:15.0', commands[0])
            self.assertIn(f'SYSROOT={sdk}', commands[0])
            self.assertIn(f'ISYSROOT={sdk}', commands[0])
            self.assertNotIn('TARGET=iphone:clang:latest:15.0', commands[0])
