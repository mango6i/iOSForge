# iOSForge

面向 iOS 15.0 及以上项目的 GitHub 构建工具。源码放在 GitHub，构建在 macOS Runner 上完成，产物可以是 `.dylib`、`.deb` 或 `.ipa`。


[网页工作台](https://mango6i.github.io/iOSForge/)

## 你可以用它做什么

- 用 Theos/Logos 编译自己编写的 rootless 动态库插件；
- 需要插件包时生成 `.deb`；
- 用自己的 Xcode 工程无证书编译 `.ipa`，交给巨魔或自签工具处理；也保留 Apple 证书导出模式；
- 在同一网页上传源码 ZIP / 文件夹、触发编译、查看最近构建，并直接下载或删除真实的 IPA、DEB、DYLIB 文件。

## 最简单的使用方式

**Token 自动识别，公开与私有各用各的仓库。** 粘贴 Token 后，网页检测当前账号可写且已安装 iOSForge 的仓库：对应公开项目时使用公开模式，对应私有项目时显示“私有（隐藏）”；多个可用目标会提供选择。源码、构建、日志、通知、删除、清理及成品始终使用当前显示的同一个仓库。Token 不会改变仓库可见性，核验失败不会自动换库。需要隐藏源码时，请建立独立 **Private 私有构建仓库** 并只授权它。Token 不会保存，组织和跨账号协作仓库暂不开放。

**从零开始请看 [完整中文教程](docs/private-build.md)**：每一步点击位置、Token 权限、私有仓库接入、包名、上传、下载、三种手动删除、自动清理、通知和工具自动更新均有说明。初始化包也附带这份教程。

Token 检查优先核验当前仓库，其他仓库按需查找；清理设置在后台读取，不再阻塞核验结果。通知结果清空且没有剩余评论时，空机器人 Issue 自动关闭并移除旧成功/失败标题；GitHub 的 Closed 历史仍保留。需要成功工作流邮件时，请在 GitHub 通知设置的 Actions 中取消 `Failed workflows only`，仅开启 Watching Email 并不等于开启成功工作流邮件。

首次使用：[下载纯净初始化包](https://mango6i.github.io/iOSForge/downloads/iosforge-starter.zip) → 解压 → 新建自己的 Private 仓库 → 将包内所有内容（包含 `.github/`）提交到仓库根目录 → 启用 Actions → 创建仅授权该仓库的 Token → 回工作台填写自己的仓库并点击“检查我的仓库”。完整步骤见[个人仓库配置指南](https://mango6i.github.io/iOSForge/guide.html#own-repository)。初始化包按明确文件清单生成，只包含编译工具与配置，不含 `sources/`、其他用户项目、测试示例、凭据或提交历史。

自己的私有构建仓库无需开启 Pages，也不需要 Fork 作者的整个仓库。私有仓库降低公开泄露风险，但不能排除不可信代码/依赖、协作者、浏览器扩展或令牌泄露风险；此前已推送到公开仓库的代码不会因此从公开历史中消失。GitHub Actions 使用仓库所属账号的额度。

打开[网页工作台](https://mango6i.github.io/iOSForge/)，按第二项[使用指南](https://mango6i.github.io/iOSForge/guide.html)逐步准备和构建。也可以在仓库的 **Actions → GitHub Actions → Run workflow** 中选择：

- `dylib`：生成动态库；
- `deb`：生成 Debian 插件包；
- `ipa`：构建 IPA；`ipa_signing` 默认 `unsigned`，不需要 Apple 证书或导出配置。

上传解压后的完整源码到 `main`，会自动识别并构建：Theos 工程输出 `.dylib` 和 `.deb`；Xcode 应用输出无证书 `.ipa`。唯一工程与唯一应用 Scheme 可自动识别，多个候选时会要求明确指定，不会随便选择。没有源码时只完成检查，不会生成虚假产物。只改网页、文档或现成二进制不会触发原生编译。

网页使用仅授权目标仓库的 Fine-grained Token：**Actions → Read and write** 用于启动和管理构建记录；**Contents → Read and write** 用于上传源码、读取和删除构建成品。令牌仅保存在当前页面内存，刷新或关闭后重新填写。不需要 Mac 安装 Xcode。通过 Git 客户端提交和 GitHub 自己的 Run workflow 使用各自的 GitHub 登录授权，不使用网页 Token。

## 版本更新

工作台右上角的“版本更新”会显示版本、发布时间和更新内容。检查自己的仓库后可查看待同步文件、立即更新或管理每小时自动更新。GitHub 更新成功提醒默认开启，仅在实际同步了工具或指南后提醒仓库所有者。手动关闭后会保留选择。红点支持暂时忽略本次版本。自动更新保护自行修改的工具文件，保留个人源码、成品和清理配置。[查看操作说明](docs/private-build.md#9-主项目更新后私有仓库如何更新)。

完整副本需要先启用 Actions。后台同步只更新默认分支，纯构建仓库会跳过网页文件。本地 Git 副本仍需手动拉取。主仓库维护者发布时，可在提交正文另起一行写 `iOSForge: 更新说明`，每条占一行，工作台最多展示六条。版本号按工具内容自动生成。

## 一站式网页操作

1. 选择 `.dylib` / `.deb` / `.ipa`，切换到“上传本地源码”。
2. 选择源码 ZIP 或完整工程文件夹，检查文件清单、目标仓库和项目名称。
3. 确认公开范围，粘贴 Token，点击“上传并编译”。源码保存在 `sources/项目名称/`，一次完整提交后自动构建所选类型。上传提交使用 `[skip ci]` 防止推送和手动编译重复运行。
4. 构建成功后，成品直接按 `sources/Download/真实文件名` 保存；网页直接显示和下载 `.ipa`、`.deb`、`.dylib`，没有外层 ZIP、项目子目录或运行编号子目录。
5. 不再需要某个成品时点击文件旁的“删除”；只删除选中的真实文件，最后一个文件删除后空的 Download 自动消失。彻底删除项目时，“项目源码管理”会一次性删除所选 `sources/项目名称/` 的全部源码，并清空共享的 `sources/Download/`。

“最近构建”支持逐条勾选、全选已加载的已结束记录、只选失败/取消、加载更早记录，以及确认后批量删除。删除所选任务记录会移除对应的 Actions 日志或当天保存的结果摘要，源码和真实产物保留。可以在当前仓库和分支中查看编译、网页发布、环境检查等记录。进行中或状态已变化的任务会跳过。打开有产物登记的构建时，网页按文件路径和内容版本显示本次仍可下载的成品。老任务缺少产物登记时，网页会明确标记列表来自当前分支的共享成品目录。

真实产物是当前目标仓库中的普通文件，不会按 14 天自动过期，单文件限制为 95 MiB。同名成品在下一次成功构建时更新。源码、日志、通知和 `sources/Download` 成品均留在同一个仓库：公开模式所有人可见，私有（隐藏）模式需要访问权限。普通删除只改变当前分支，不会抹掉旧 Git 提交中的历史副本。

后续重编选择“使用仓库源码”，填写 `sources/项目名称`。所选目录中的唯一工程自动识别；Xcode 路径覆盖项从仓库根目录填写，且必须在所选目录内。指定目录后不使用根配置中的固定工程路径和 Scheme，最低 iOS、架构与打包布局仍使用根配置。

从“任务记录”打开本次构建。运行中点“查看进度”，成功点“查看产物”，失败点“查看日志”，已清理的记录点“查看结果”。失败时优先显示出错的任务。点“只看错误”查看 Theos、make、clang、链接器和 dpkg 的报错及上下文。每份原始日志最多读取前 16 MiB，精简长日志时优先保留识别到的首处编译错误和读取范围内的末尾输出。需要完整原文时，请在清理前打开 GitHub 原始任务。

自动清理按规则移除原始任务、源码和对应成品。同一仓库的当日日志最多保留 20 次结果与精简错误摘要，次日重新读取时不再显示。失败通知附上已取得的摘要。私有摘要保存在对应私有仓库，普通 Git 删除仍保留历史副本。工作台只在当前页面内存暂存日志。“清空并暂停”仅影响本页，GitHub 原始记录、已保存的摘要和剪贴板内容仍在。

“自动清理”中的“构建结果通知”和“清理完成通知”可分别保存。新安装默认开启，旧仓库的清理通知沿用原通知设置。每批实际删除生效后，机器人在对应的清理提交下 @ 仓库所有者，列出构建编号、删除数量和北京时间。公开仓库的评论公开。取消“接收本次任务通知”可静音单个任务。可在“运行日志 → 清理记录（今天）”核对删除详情和通知状态。邮件由 GitHub 按账户设置投递。

若 Theos 工程根目录的 `control` 使用 Windows CRLF 换行，请根据构建提示改为 LF。一次构建生成多个新 DEB 时会列出候选包，请单独选择目标子工程。多个动态库的文件名不能重名。证书导出的 IPA 必须只有一个候选文件。云端只发布本次命令实际生成的文件，忽略 `dist` 中的旧包。

插件编译与链接固定使用已安装的 Theos patched SDK，避免 `latest` 选到缺少 Preferences 私有框架的普通 Xcode SDK。环境自检分别运行 DEB、DYLIB 和组合构建，检查设置面板、rootless DEB、arm64 / arm64e DYLIB，并用临时工程验证两种插件构建失败时能捕获编译错误。打开私有任务原始链接时，请在 GitHub 登录有权限的账号。

网页限制：ZIP ≤ 1 GB、展开后 / 文件夹 ≤ 2 GB、最多 100000 个文件、单文件 ≤ 500 MB。支持 ZIP64（中央目录最多 64 MB），不支持加密与分卷。逐文件读取和上传，按 GitHub 写入频率等待，不再限制为 150 个二进制/大文件。GitHub 递归文件树被截断时，会分目录读取核对，不会信任不完整的目录结果。含符号链接、子模块或已有 Git LFS 指针的复杂工程应使用 Git 客户端。解压组件 fflate 0.8.2 已随网站提供并附 MIT 许可。

超过 100 MB 的源码文件会自动拆成 ≤ 50 MB 的分块，保存到项目中的 `.iosforge-parts/`；`.iosforge-large-files.json` 记录原路径、大小、权限、SHA-256 和分块摘要。构建入口会在识别与编译前流式校验并还原文件，不需要 Git LFS，也不会把 500 MB 原文件作为一个 Git blob 提交。2000 个文件及以上的工程，会将 ≤ 2 MB 的小二进制文件批量编码为文本树条目，避免逐文件发出成千上万个 blob 写入请求；构建前同样会还原真实字节，不能把仓库里的传输表示直接当成原图片或二进制。传输清单最多 64 MB。更新时保留未选择的旧文件，只清除已被替换且归属校验匹配的旧分块；删除项目或到期清理会连同整个项目的分块与传输表示一并删除。这两个保留路径不能作为用户源码上传。

通过 Git 客户端克隆后，可运行 `python -m iosforge.source_parts --source-dir sources/项目名称` 校验并还原；还原后的超大文件仍不能直接作为普通 Git blob 推送，请继续用网页更新。旧构建仓库须先同步工具，网页会在传输型上传前检查还原模块是否存在。此处是源码上传上限，不改变 GitHub 原生产物文件与账户存储/API 配额。

IPA 的“包名（Bundle ID）”位于 Xcode 工程路径和 Scheme 下方，留空使用工程默认；填入 `com.example.myapp` 后，本次构建使用此标识，并验证产物内的真实 Bundle ID。命令行对应 `build-app --bundle-id com.example.myapp`。不会修改应用显示名称，也不会将新包名提交回源码；签名导出仍需匹配新包名的证书、描述文件及权限。

更新同一目录时需勾选允许覆盖。仅更新本次上传的同名文件，保留其余旧文件。写入前会重新核验目标仓库和公开范围，变化或读取失败时停止。公开模式下源码和产物公开。常见凭据检查可能漏检，上传前请自行核对。

上传中断时请保留当前页面和文件选择。在同一仓库重试可复用已校验的文件分块，刷新或关闭页面会丢失这份临时缓存。源码保存后若构建提交响应中断，网页会按随机请求编号查找任务，只查询进度，避免重复启动。看到“状态待核对”时先刷新任务记录，到同一仓库的 Actions 核对请求编号。确认没有同一任务后，再用“使用仓库源码”启动构建。

## 已配置的云端环境

- macOS 15、Xcode 16.4、iPhoneOS SDK、Python 3.12、Ruby 3.3、CocoaPods 1.16.2。
- Theos 与补充 SDK 固定到已选定的提交，提供 iOS 15.6 / 16.5 补充 SDK；Xcode 自带 SDK 用于原生应用。SDK 版本不等于应用的最低系统版本。
- GNU Make、ldid、dpkg；默认插件目标 iOS 15.0、arm64 + arm64e、rootless。
- Podfile 自动 `pod install`；有锁文件时使用 `--deployment`，有 Gemfile 时先 `bundle install` 再 `bundle exec pod install`。CocoaPods 完成后自动选择唯一 workspace；SPM 由 Xcode 解析。
- Git 子模块递归拉取、Git LFS 拉取、Theos 安装缓存、输入与产物检查。并发请求不会取消已运行的编译。

在 **Actions → Check build environment → Run workflow** 可真实检查 IPA、CocoaPods、SPM、Theos/Logos、dylib 与 rootless deb。探针源码和产物只写入临时 Runner，结束后删除；仓库不会重新添加示例工程或测试目录。自检成功不代表未来项目源码或真机安装一定成功。

如果工程要求其他已安装的 Xcode 版本，可在仓库 Actions Variables 设置 `IOSFORGE_XCODE_VERSION`。Flutter、React Native、Carthage、私有依赖及特殊构建工具不是通用自动安装范围；需遵循原项目要求，可通过下方准备脚本接入。不要提交私钥或依赖凭据。

网页控制台位于 [`web/`](web/)。第一次发布时，在 **Settings → Pages → Source** 选择 **GitHub Actions**，然后运行 `Publish iOSForge Web`。网页不会保存 GitHub Token，只在当前页面内存中调用 GitHub API。

## 项目配置

根目录的 [`iosforge.toml`](iosforge.toml) 默认最低系统版本为 iOS 15.0，不允许低于 15.0：

```toml
[project]
name = "iOSForge Project"
kind = "tweak"
minimum_ios = "15.0"

[theos]
# 单工程可省略，多个工程时指定：
# project_dir = "plugin"
archs = ["arm64", "arm64e"]
package_scheme = "rootless"

[app]
# project = "MyApp.xcodeproj"
# scheme = "MyApp"
configuration = "Release"

[build]
# 可选：特殊项目的依赖准备脚本，路径必须在仓库内。
# prepare_script = "ci/prepare.sh"
```

`kind` 支持 `tweak`、`app` 和 `hybrid`；构建命令会按目标解析对应工程。Xcode 和 Theos 均使用这里的最低系统版本，默认 15.0；插件架构和包布局也由这些配置传入，覆盖普通 Makefile 同名变量。源码与依赖仍需兼容目标系统；仅支持 arm64 的依赖需将 archs 改为 `["arm64"]`。

## IPA 无证书编译

1. 上传完整 Xcode 应用工程及依赖，确认 Scheme 已共享。
2. 在网页选择 `.ipa`，保留默认的“无证书编译”。
3. 单工程与唯一应用方案可留空；多个候选时填写真实工程路径和 Scheme，然后启动构建。也可直接等待上传源码后自动开始的构建。
4. 构建完成后，网页直接显示真实文件名 `MyApp-unsigned.ipa`；点击“下载 IPA”即可，无需解压外层 ZIP。

此模式关闭 Xcode 代码签名，直接将归档中的应用打包为 `Payload/*.app`，**不需要 Apple 开发者证书、Provisioning Profile 或 ExportOptions.plist**。嵌入的扩展、框架、文件权限与包内符号链接会随应用一起打包。

未签名 IPA 不能直接在普通设备安装。已经安装且兼容 [TrollStore](https://github.com/opa334/TrollStore) 的设备可交给巨魔处理；其他用户应交给自己的签名工具签名后安装。iOS 15+ 编译支持不代表所有 iOS 15+ 都支持巨魔。特殊 entitlements 需按项目另行处理，无证书打包不会自动把权限文件嵌入二进制或授予特殊权限。

如要使用证书导出，选择 `signed`，提供 `ExportOptions.plist`，并自行在工作流中配置证书与描述文件导入；本通用流程不会自动安装证书。完整说明见[指南第七节](https://mango6i.github.io/iOSForge/guide.html#ipa-config)。

## 本地命令

```bash
python -m pip install -e .
iosforge validate
iosforge build-dylib
iosforge build-deb
iosforge --source-dir sources/MyPlugin build-dylib
iosforge build-app --project MyApp.xcodeproj --scheme MyApp --unsigned
# 已配置本地 Apple 签名环境时：
iosforge build-app --project MyApp.xcodeproj --scheme MyApp --export-options ExportOptions.plist
```

本地编译插件需要 Theos；Windows 用户建议直接使用 GitHub Actions。

## 目录说明

- `.github/workflows/`：插件、IPA 和网页发布流程；
- `iosforge/`：构建工具源码；
- `web/`：网页控制台；
- `sources/Download/`：首次构建成功后自动创建，直接保存真实 IPA、DEB、DYLIB 文件；最后一个文件删掉后空目录自动消失；
- 你自己的 Theos / Xcode 工程：唯一时自动识别；多个时在配置或 IPA 参数中指定。

## 安全边界

iOSForge 只处理你拥有或获授权修改的项目，不包含破解、解密、盗版 App 分发或绕过 Apple 签名校验的功能。不要把证书私钥、Provisioning Profile 密码或 GitHub Token 提交到仓库。

## License

MIT
