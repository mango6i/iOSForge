"""Build temporary probes on the runner; never add example projects to the repository."""
from __future__ import annotations

import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile

from .cli import main as cli
from .diagnostics import clean, excerpt
from .process import BuildError, command_path, run


def write(root: Path, name: str, content: str) -> None:
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def verify_plugin_commands(root: Path) -> None:
    """Check the two web build commands independently, using disposable projects."""
    for kind in ("deb", "dylib"):
        project = root / f"probe-{kind}"
        shutil.copytree(root / "plugin", project)
        output = root / "outputs" / kind
        args = ["--source-dir", project.name, f"build-{kind}", "--output-dir", str(output)]
        run([sys.executable, "-m", "iosforge", *args], cwd=root)
        products = list(output.iterdir())
        if len(products) != 1 or products[0].suffix != f".{kind}":
            raise BuildError(f"Unexpected build-{kind} outputs: {products}")
        if kind == "deb":
            identity = subprocess.check_output(
                [command_path("dpkg-deb"), "--field", products[0], "Package"], text=True,
            ).strip()
            if identity != "com.iosforge.environment-probe":
                raise BuildError(f"Wrong DEB package identity: {identity}")
        else:
            run([command_path("xcrun"), "lipo", products[0], "-verify_arch", "arm64", "arm64e"])

        # A real compiler failure must surface in diagnostics even with an older package on disk.
        marker = f"iosforge_{kind}_expected_compile_error"
        write(project, "Tweak.xm", f"#error {marker}\n")
        failed = root / "outputs" / f"failed-{kind}"
        check = subprocess.run(
            [sys.executable, "-m", "iosforge", *args[:-1], str(failed)],
            cwd=root, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace",
        )
        detail = excerpt(clean(check.stdout))
        if check.returncode == 0 or marker not in detail or (failed.exists() and any(failed.iterdir())):
            raise BuildError(f"build-{kind} negative probe failed:\n{detail}")
        print(f"PASS build-{kind}: isolated output, compiler failure captured, no stale output", flush=True)


def verify() -> None:
    for tool in ["xcodebuild", "xcrun", "pod", "bundle", "ldid", "dpkg-deb", "xcodegen"]:
        command_path(tool)
    with TemporaryDirectory(prefix="iosforge-environment-", dir=os.environ.get("RUNNER_TEMP")) as folder:
        root = Path(folder)
        write(root, "iosforge.toml", '[project]\nname="EnvironmentProbe"\nkind="hybrid"\nminimum_ios="15.0"\n')
        write(root, "plugin/Makefile", 'include $(THEOS)/makefiles/common.mk\nTWEAK_NAME = ForgeProbe\nForgeProbe_FILES = Tweak.xm\nForgeProbe_CFLAGS = -fobjc-arc\ninclude $(THEOS_MAKE_PATH)/tweak.mk\nSUBPROJECTS += preferences\ninclude $(THEOS_MAKE_PATH)/aggregate.mk\n')
        write(root, "plugin/Tweak.xm", '#import <Foundation/Foundation.h>\n%ctor { @autoreleasepool { NSLog(@"iOSForge environment probe"); } }\n')
        write(root, "plugin/control", 'Package: com.iosforge.environment-probe\nName: Environment Probe\nVersion: 1.0.0\nArchitecture: iphoneos-arm\nDescription: Temporary compiler environment probe, never installed\nMaintainer: iOSForge\nAuthor: iOSForge\nSection: Tweaks\nDepends: mobilesubstrate\n')
        write(root, "plugin/ForgeProbe.plist", '<?xml version="1.0"?><plist version="1.0"><dict><key>Filter</key><dict><key>Bundles</key><array><string>com.iosforge.environment-probe</string></array></dict></dict></plist>')
        write(root, "plugin/preferences/Makefile", 'include $(THEOS)/makefiles/common.mk\nBUNDLE_NAME = ForgePrefsProbe\nForgePrefsProbe_FILES = Prefs.m\nForgePrefsProbe_CFLAGS = -fobjc-arc\nForgePrefsProbe_FRAMEWORKS = UIKit\nForgePrefsProbe_PRIVATE_FRAMEWORKS = Preferences\nForgePrefsProbe_INSTALL_PATH = /Library/PreferenceBundles\ninclude $(THEOS_MAKE_PATH)/bundle.mk\n')
        write(root, "plugin/preferences/Prefs.m", '#import <Preferences/PSListController.h>\n@interface ForgePrefsProbe : PSListController\n@end\n@implementation ForgePrefsProbe\n@end\n')
        write(root, "plugin/preferences/Resources/Info.plist", '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.iosforge.prefs-probe</string><key>CFBundleExecutable</key><string>ForgePrefsProbe</string></dict></plist>')
        write(root, "app/Sources/ProbeApp.swift", 'import SwiftUI\nimport ProbeSupport\n@main struct ProbeApp: App { var body: some Scene { WindowGroup { Text(ProbeSupport.message) } } }\n')
        write(root, "app/ProbeSupport/Package.swift", '// swift-tools-version:5.9\nimport PackageDescription\nlet package = Package(name: "ProbeSupport", platforms: [.iOS(.v15)], products: [.library(name: "ProbeSupport", targets: ["ProbeSupport"])], targets: [.target(name: "ProbeSupport")])\n')
        write(root, "app/ProbeSupport/Sources/ProbeSupport/ProbeSupport.swift", 'public enum ProbeSupport { public static let message = "Environment ready" }\n')
        write(root, "app/LocalPod/ProbeKit.h", '#import <Foundation/Foundation.h>\n@interface ProbeKit : NSObject\n@end\n')
        write(root, "app/LocalPod/ProbeKit.m", '#import "ProbeKit.h"\n@implementation ProbeKit\n@end\n')
        write(root, "app/LocalPod/ProbeKit.podspec", "Pod::Spec.new do |s|\n  s.name = 'ProbeKit'\n  s.version = '1.0.0'\n  s.summary = 'Local environment probe'\n  s.homepage = 'https://github.com/mango6i/iOSForge'\n  s.license = { :type => 'MIT', :text => 'Temporary environment check' }\n  s.author = 'iOSForge'\n  s.source = { :git => 'https://github.com/mango6i/iOSForge.git' }\n  s.ios.deployment_target = '15.0'\n  s.source_files = '*.{h,m}'\nend\n")
        write(root, "app/Podfile", "platform :ios, '15.0'\nproject 'EnvironmentProbe.xcodeproj'\ntarget 'EnvironmentProbe' do\n  pod 'ProbeKit', :path => './LocalPod'\nend\n")
        spec = {
            "name": "EnvironmentProbe",
            "options": {"deploymentTarget": {"iOS": "15.0"}},
            "packages": {"ProbeSupport": {"path": "ProbeSupport"}},
            "targets": {"EnvironmentProbe": {
                "type": "application", "platform": "iOS", "sources": ["Sources"],
                "dependencies": [{"package": "ProbeSupport"}],
                "settings": {"base": {"PRODUCT_BUNDLE_IDENTIFIER": "com.iosforge.environment-probe", "GENERATE_INFOPLIST_FILE": "YES", "SWIFT_VERSION": "5.0", "TARGETED_DEVICE_FAMILY": "1,2"}},
                "scheme": {"gatherCoverageData": False},
            }},
        }
        write(root, "app/project.json", json.dumps(spec))
        run([command_path("xcodegen"), "generate", "--spec", root / "app/project.json"], cwd=root / "app")
        common = ["--manifest", str(root / "iosforge.toml")]
        verify_plugin_commands(root)
        if cli([*common, "--source-dir", "plugin", "build-tweak", "--output-dir", str(root / "outputs/plugin")]):
            raise BuildError("Theos probe failed")
        if cli([*common, "--source-dir", "app", "build-app", "--unsigned", "--output-dir", str(root / "outputs/app")]):
            raise BuildError("Unsigned Xcode/CocoaPods/Swift Package probe failed")
        package = next((root / "outputs/plugin").glob("*.deb"))
        deb_list = subprocess.check_output([command_path("dpkg-deb"), "--contents", str(package)], text=True)
        if "var/jb/" not in deb_list or "ForgeProbe.dylib" not in deb_list or "ForgePrefsProbe.bundle/ForgePrefsProbe" not in deb_list:
            raise BuildError("Rootless package paths are incorrect")
        dylib = root / "outputs/plugin/ForgeProbe.dylib"
        run([command_path("xcrun"), "lipo", dylib, "-verify_arch", "arm64", "arm64e"])
        ipa = next((root / "outputs/app").glob("*-unsigned.ipa"))
        with zipfile.ZipFile(ipa) as archive:
            if archive.testzip() is not None:
                raise BuildError("IPA ZIP validation failed")
            info = plistlib.loads(archive.read("Payload/EnvironmentProbe.app/Info.plist"))
            if info.get("MinimumOSVersion") != "15.0":
                raise BuildError(f"Wrong IPA minimum version: {info.get('MinimumOSVersion')}")
            binary = archive.read("Payload/EnvironmentProbe.app/EnvironmentProbe")
            if not binary:
                raise BuildError("IPA executable is missing")
        report = "\n".join([
            "## 编译环境自检通过", "",
            "- Xcode 真机归档与无证书 IPA 打包：通过（最低 iOS 15.0）",
            "- CocoaPods 本地依赖安装与 workspace 自动选择：通过",
            "- Swift Package 本地依赖解析与链接：通过",
            "- Theos / Logos：通过（arm64 + arm64e）",
            "- DEB 和 DYLIB 单独构建、编译失败摘要与旧产物隔离均通过",
            "- rootless .deb 打包及 .dylib 提取：通过",
            "- Preferences 私有框架与设置面板链接、打包：通过",
            "", "所有探针源码与产物只存在于临时 Runner 中，结束后删除；不代表用户未来项目已编译或通过真机安装验证。",
        ])
        print(report)
        if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
            with Path(summary).open("a", encoding="utf-8") as handle:
                handle.write(report + "\n")


if __name__ == "__main__":
    verify()
