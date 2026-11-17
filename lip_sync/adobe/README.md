# Aliyat Lip Sync · Adobe 2022 面板

适用于 Premiere Pro 22.x 和 After Effects 22.x，使用 CEP 11。0.2.0 可以在宿主中制作、保存和更新口型项目。开发包内置 AYTool 的口型脚本。请在 **工具路径** 指定带 Pillow 的 Python 3.11+，或使用系统中可直接找到的 `python`。

## Windows 开发安装

1. 将插件文件夹复制到 `%APPDATA%\Adobe\CEP\extensions\com.aliyat.lipsync`。复制后 `CSXS\manifest.xml` 应直接位于该文件夹下。
2. 这份开发包未签名。按 Adobe 的 CEP 11 开发安装说明，在当前用户注册表的 `HKEY_CURRENT_USER\Software\Adobe\CSXS.11` 下设定字符串值 `PlayerDebugMode` 为 `1`。
3. 重启 Adobe 应用，在 **窗口 → 扩展 → Aliyat Lip Sync** 打开面板。测试完成后可移除插件文件夹，并将 `PlayerDebugMode` 恢复至原先状态。

[Adobe CEP 11 开发安装说明](https://github.com/Adobe-CEP/CEP-Resources/blob/master/CEP_11.x/Documentation/CEP%2011.1%20HTML%20Extension%20Cookbook.md#development-machine-setup)

## 在面板制作口型

1. 点 **新建**。在时间线选中按原速播放的 PCM16 WAV，点 **使用时间线所选对白**，自动填入源入点、出点、画布和帧率。也可以点击 **选择 WAV** 后填写参数。29.97 fps 使用 `30000/1001`。
2. 用 **添加 PNG** 批量引用嘴图，设置每张图的定位点和默认嘴型。可选参考立绘会按画布尺寸显示，点击预览画布或输入坐标设置角色嘴部锚点。生成的透明嘴层与参考立绘分开。
3. 使用 **手工标注** 时直接添加区间。自动分析可选 Rhubarb 或 MFA，并在 **工具路径** 设置对应程序。给嘴图填写发音标签，Rhubarb 可用 `A`–`H`、`X`，同一张嘴图可对应多个标签。MFA 还需要选择台词、词典和声学模型。分析完成后可从识别列表把区间加入手修，手修时间以所选对白源范围为零点。
4. 保存时选一个用于口型项目的文件夹。面板保存配置及素材引用，并将外部素材复制到项目目录。重新打开该目录里的 `project.json` 可继续编辑。已写入 Adobe 工程的媒体位于项目的 `.aliyat-lip-sync` 目录，归档时请带上整个口型项目。

## 写入 Premiere Pro

在时间线选中原对白，点 **刷新轨道**，选择角色底图上方的空闲轨道，再点 **对齐并插入嘴层**。面板会生成透明序列并对齐到最近的视频帧。修改后选中旧嘴层，点 **更新所选嘴层** 即可重新生成并替换。替换保留片段位置和裁剪，要求新旧对白源区间、画布、帧率和帧数一致，素材在当前项目中只使用一次。

## 写入 After Effects

在当前合成选中原对白 WAV 层，点 **对齐到当前合成**。面板加入与原对白对齐的透明嘴层预合成，并静音预合成内的对白。也可以点 **生成可编辑合成**，在独立合成中同时查看裁剪对白和嘴型。展开生成合成中的 **Mouth poses → 时间重映射** 可编辑保持关键帧。

两种宿主均可通过 **已有交换包** 导入过去生成的 v1 包。

## 回归测试

在插件源码目录使用 Node.js 18+ 运行 `node --test test_adobe.js test_author.js`。将 `AY_LIP_SYNC_TEST_PYTHON` 指向可运行的 Python 以测试实际生成，另可配置 `AY_LIP_SYNC_TEST_RHUBARB` 和 `AY_LIP_SYNC_TEST_DIALOGUE` 测试自动分析和复用。

使用 `pwsh -File package.ps1 -Out <目标 ZIP>` 构建开发包。
