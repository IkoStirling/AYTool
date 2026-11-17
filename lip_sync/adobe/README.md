# Aliyat Lip Sync · Adobe 2022 面板

适用于 Premiere Pro 22.x 和 After Effects 22.x，使用 CEP 11。面板在本地读取 AYTool 口型工具导出的 `lip-sync.json`。请保留交换包中的 WAV、嘴图及透明帧的目录结构。0.1.1 可直接读取已有的 v1 交换包。

## Windows 开发安装

1. 将插件文件夹复制到 `%APPDATA%\Adobe\CEP\extensions\com.aliyat.lipsync`。复制后 `CSXS\manifest.xml` 应直接位于该文件夹下。
2. 这份开发包未签名。按 Adobe 的 CEP 11 开发安装说明，在当前用户注册表的 `HKEY_CURRENT_USER\Software\Adobe\CSXS.11` 下设定字符串值 `PlayerDebugMode` 为 `1`。
3. 重启 Adobe 应用，在 **窗口 → 扩展 → Aliyat Lip Sync** 打开面板。测试完成后可移除插件文件夹，并将 `PlayerDebugMode` 恢复至原先状态。

[Adobe CEP 11 开发安装说明](https://github.com/Adobe-CEP/CEP-Resources/blob/master/CEP_11.x/Documentation/CEP%2011.1%20HTML%20Extension%20Cookbook.md#development-machine-setup)

## Premiere Pro

1. 用 AYTool 的 `export --format png` 导出口型包。让 Premiere 序列帧率与包一致，使用相同画布尺寸可保持原有嘴部坐标。
2. 选中时间线上的原始 PCM16 WAV 对白。可裁剪对白，保留的源范围须覆盖整个口型包，播放速度须为 100% 正向。
3. 在面板打开 `lip-sync.json`，点击 **刷新轨道** 并选择一条在该范围内空闲且解锁的视频轨。点击 **对齐并插入嘴层**。非整帧的起点会对齐到最近的视频帧。轨道顺序变动时，面板仍使用所选轨道。若轨道已删除，刷新后再选择。
4. 修正嘴型时，从 AYTool 导出到新目录。选中已有嘴层，再打开新包并点击 **更新所选嘴层**。保留旧包，直至替换成功。新旧包须使用相同对白源区间、画布、帧率和帧数。素材在该项目中须只被一个时间线片段使用。

导入后是一段透明叠加片段。逐嘴型修正写入 AYTool 项目后重新导出。如果 Premiere 拒绝自动导入，可手动选择 `frames/frame_00000000.png` 并勾选 **图像序列**，通过 **修改 → 解释素材** 设为交换包帧率，再将片段放到原对白时间线起点加上口型包源入点与对白源入点的差值。包中源入点的秒数为 `audio.sourceStartFrame / audio.sampleRate`。

[Adobe PNG 序列导入说明](https://helpx.adobe.com/premiere/desktop/organize-media/import-files/import-images-as-image-sequence.html)

## After Effects

在面板选择 `lip-sync.json`，然后点击 **生成可编辑嘴型合成**。输出合成同时包含已裁剪对白和嘴型预合成。展开嘴型层的 **时间重映射** 编辑保持关键帧。面板仅在采样到的嘴型发生变化时建立新的关键帧。预合成的每一帧对应一个嘴型，可以独立调整嘴图、锚点和位置。

## 回归测试

在插件源码目录使用 Node.js 18+ 运行 `node --test test_adobe.js`。覆盖 PCM 裁剪和导出长度校验、缺帧和画布不一致、分数帧率对齐、目标轨变更与冲突、替换回滚和 AE 的帧采样。
