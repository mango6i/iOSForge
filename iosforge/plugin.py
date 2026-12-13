from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import tempfile
import unicodedata

from .manifest import Manifest
from .process import BuildError, command_path, run


def patched_sdk(theos_root: Path) -> tuple[str, Path]:
    candidates = []
    for sdk in (theos_root / "sdks").glob("iPhoneOS*.sdk"):
        match = re.fullmatch(r"iPhoneOS(\d+(?:\.\d+)*)\.sdk", sdk.name)
        if match and (sdk / "System/Library/PrivateFrameworks/Preferences.framework/Preferences.tbd").is_file():
            candidates.append((tuple(map(int, match[1].split("."))), match[1], sdk))
    if not candidates:
        raise BuildError("Theos patched SDK is missing Preferences.framework. Re-run environment setup; an unpatched Xcode SDK cannot build preference bundles.")
    _, version, path = max(candidates)
    return version, path


def _check_control_line_endings(project_dir: Path) -> None:
    # Theos gives the project-root control file priority over any layout.
    # Custom layouts are left to Theos so we do not guess which file it uses.
    control = project_dir / "control"
    if not control.is_file():
        return
    with control.open("rb") as source:
        if any(b"\r" in line for line in source):
            raise BuildError(f"Theos control 文件包含 CRLF 或 CR 换行：{control}。请改用 Unix LF 换行后重新构建。")


def _packages(project: Path) -> dict[Path, tuple[int, int, int]]:
    folder = project / "packages"
    if folder.is_symlink():
        raise BuildError("Theos 的 packages 目录不能是符号链接。")
    packages = {}
    for path in folder.glob("*.deb"):
        if path.is_symlink() or not path.is_file():
            continue
        info = path.stat()
        packages[path] = (info.st_ino, info.st_size, info.st_mtime_ns)
    return packages


def _build_package(manifest: Manifest) -> Path:
    if manifest.theos_project_dir is None:
        raise BuildError("No Theos project configured")
    project_dir = manifest.theos_project_dir
    if not (project_dir / "Makefile").exists():
        raise BuildError(f"Theos Makefile not found in {project_dir}")
    _check_control_line_endings(project_dir)

    theos_root = manifest.theos_root or (Path(os.environ["THEOS"]) if os.environ.get("THEOS") else None)
    if theos_root is None:
        raise BuildError("Set THEOS or configure [theos].root before building a plugin")
    if not theos_root.exists():
        raise BuildError(f"Theos root does not exist: {theos_root}")
    sdk_version, sdk_path = patched_sdk(theos_root)
    print(f"Theos patched SDK: {sdk_version} ({sdk_path}); private framework stubs verified.", flush=True)

    make = shutil.which("gmake") or command_path("make")
    before = _packages(project_dir)
    run([
        make, "package", "FINALPACKAGE=1", f"THEOS={theos_root}",
        f"TARGET=iphone:clang:{sdk_version}:{manifest.minimum_ios}",
        f"SYSROOT={sdk_path}", f"ISYSROOT={sdk_path}",
        f"ARCHS={' '.join(manifest.theos_archs)}",
        f"THEOS_PACKAGE_SCHEME={'' if manifest.package_scheme == 'rootful' else 'rootless'}",
    ], cwd=project_dir)
    packages = sorted(path for path, stamp in _packages(project_dir).items() if before.get(path) != stamp)
    if not packages:
        raise BuildError("Theos 没有在 packages/ 生成新的 .deb 文件，请检查 Makefile 的 package 目标。")
    if len(packages) != 1:
        names = "、".join(path.name for path in packages)
        raise BuildError(f"本次构建生成多个 .deb 文件，无法确定目标包。请单独构建所需子工程。候选文件为 {names}")
    if not packages[0].stat().st_size:
        raise BuildError(f"Theos 生成的 .deb 文件为空，请检查打包步骤。文件为 {packages[0].name}")
    return packages[0]


def _copy_outputs(files: list[Path], output_dir: Path) -> list[Path]:
    """Stage all copies before replacing any finished plugin files."""
    names = {unicodedata.normalize("NFC", path.name).casefold() for path in files}
    if len(names) != len(files):
        raise BuildError("包内存在同名 dylib，无法安全地合并输出。请调整插件名称。")
    output_dir.mkdir(parents=True, exist_ok=True)
    results = [output_dir / source.name for source in files]
    with tempfile.TemporaryDirectory(prefix=".iosforge-", dir=output_dir) as folder:
        stage = Path(folder)
        for source, result in zip(files, results):
            if source.is_symlink() or not source.is_file() or not source.stat().st_size:
                raise BuildError(f"插件产物为空或不是普通文件。请检查 {source.name}")
            if result.is_symlink() or (result.exists() and not result.is_file()):
                raise BuildError(f"产物位置已被符号链接或目录占用。请检查 {result}")
            shutil.copy2(source, stage / source.name)
        # A second rename can fail even after staging succeeded (e.g. a locked
        # DLL). Keep the previous set intact on ordinary replacement failures.
        backups = stage / "previous"
        backups.mkdir()
        for result in results:
            if result.exists():
                shutil.copy2(result, backups / result.name)
        replaced: list[Path] = []
        try:
            for result in results:
                os.replace(stage / result.name, result)
                replaced.append(result)
        except OSError:
            for result in reversed(replaced):
                backup = backups / result.name
                if backup.exists():
                    os.replace(backup, result)
                else:
                    result.unlink(missing_ok=True)
            raise
    return results


def build_deb(manifest: Manifest, output_dir: Path) -> list[Path]:
    return _copy_outputs([_build_package(manifest)], output_dir)


def build_plugin(manifest: Manifest, output_dir: Path) -> list[Path]:
    package = _build_package(manifest)
    return extract_dylibs(package, output_dir)


def extract_dylibs(package: Path, output_dir: Path, *, include_package: bool = False) -> list[Path]:
    dpkg_deb = command_path("dpkg-deb")
    with tempfile.TemporaryDirectory(prefix="iosforge-dylib-") as folder:
        extracted = Path(folder) / "package"
        run([dpkg_deb, "--extract", package, extracted])
        dylibs = sorted(extracted.rglob("*.dylib"))
        if not dylibs:
            raise BuildError(f"Theos package contains no .dylib: {package}")
        return _copy_outputs([package, *dylibs] if include_package else dylibs, output_dir)


def build_all(manifest: Manifest, output_dir: Path) -> list[Path]:
    return extract_dylibs(_build_package(manifest), output_dir, include_package=True)
