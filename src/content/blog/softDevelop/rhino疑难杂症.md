---
title: Rhino 疑难杂症
titleEn: Rhino Troubleshooting
date: 2026-09-12
update: 2026-12-25
description: Rhino 8 与 9 的排查记录。按症状查找 Turtle 图标、工具列、脚本和材质问题，以及 Grasshopper 中 pOd 标签缺失、加载报错的处理办法。
author:
  - zhenliu
category:
  - soft
  - rhino
status: public
---

遇到插件“装了却看不见”，我先查两件事。Rhino 实际读的是哪一份文件？读完以后，工具列或组件有没有注册并显示？这两个问题分开查，可以少做很多次重装。

## Rhino 工具列

### Mac 上 color-material-turtle 的 31 个按钮只显示文字

Rhino 8 里，`color-turtle` 的白圆图标正常，`color-material-turtle` 的 31 个按钮却先显示默认蓝色图标，后来只剩文字。反复改图标没有效果。

**先用 `_-Toolbar` 查库路径。** 在 Library 里输入库名 `Turtle`，选 List。这里容易输错，`color-material-turtle` 是工具列名。那次 Mac 上通过 Yak 安装的版本，实际读取的是这份文件。

```text
~/Library/Application Support/McNeel/Rhinoceros/packages/8.0/turtle/1.0.0/Turtle.rui
```

UI 目录、两处 MacPlugIns 和源代码 Resources 里的四份 RUI 都有 275 个图标，唯独安装目录里那份只有 244 个。差的 31 个正好是新按钮引用的图标。旧版仍有白圆图标，所以另一条工具列看起来正常。

保存工作并完全退出 Rhino，把实际加载的文件备份为 `Turtle.rui.bak-yakold`，再用新版覆盖。当时核对了五份文件的 MD5，重启后图标恢复。换一台电脑时，包版本和路径要以 List 的结果为准。

**如果只有个别图标缺失**，逐个核对宏的 `bitmap_id` 和 `icon` 的 `guid`。这台 Mac 能显示下面这种 32 × 32 的单张 PNG，原来内嵌的 `<light><svg><rect/>` 写法则只显示按钮文字。

```xml
<!-- 示例省略了部分 Base64 数据 -->
<icon guid="837c614b-c763-41b8-98d4-dda7ffd07f3c" name="837c614b-c763-41b8-98d4-dda7ffd07f3c.png">
  <png>iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0…</png>
</icon>
```

纯色方块用 RGB 即可，半透明的 A120 项用 RGBA 加黑色描边。图标文件名沿用 `guid.png`。如果当次正常、重启又变旧，再查下一节的用户覆盖文件。

### 删除旧工具列后，Toolbars 面板空白或变灰

2026-09-27 清理 `ColorOL-CO`、`material-co`、`Material-ma`、`Mouse-mo` 后，四条新工具列全部消失。用 `_-Toolbar` 列出 Turtle 库，仍能看到 Turtle 主工具列、`color-turtle`、`color-material-turtle` 和 `material-turtle`。

**先试恢复显示。** 运行 `_-Toolbar`，依次选 Library → Turtle → List，再选 Toolbar → Show。等提示变成 `Toolbar name` 后输入工具列名，确认 Yes。也可以在 Window → Containers 中勾选。在 `Choose toolbar option` 阶段提前输入名称会报 `Unknown command`。

如果重启后又消失，先退出 Rhino，备份 RUI 和 `settings/Scheme__Default/` 下的相关 XML，再检查这三处。

| 文件 | 检查什么 | 本次处理 |
| --- | --- | --- |
| `Turtle.rui` | `tool_bar_groups` 里有四个空 `<item>`，新工具列没有加入组 | 清掉空项，为新工具列补齐引用和默认显示位置 |
| `OpenLink_7338352c-….xml` 或 `Turtle_7338352c-….xml` | 用户覆盖文件仍引用旧图标、已删除的工具列或右键宏 | 备份后移开对应库的旧覆盖文件，保留其他库的设置 |
| `containers.xml` | 旧 `dock_bar` 仍引用已删除的 GUID | 只清理确认失效的记录，保留现有停靠位置和浮窗坐标 |

这次真正缺的是工具列组里的引用。每条新工具列都要用自己的 GUID，结构如下。

```xml
<tool_bar_reference guid="工具列的 GUID">
  <dock_bar_info visible="1" dock_location="top"/>
</tool_bar_reference>
```

重新显示后，`containers.xml` 应有对应的 `dock_bar`，其中 `visible="True"`，`selected_item` 指向正确的工具列。关闭并重开 Rhino，确认四条工具列仍在。本次 Show 操作没有重新生成旧覆盖文件。

Mac 上用辅助功能检查菜单时，切换菜单后要重新读取元素索引。菜单卡住可按 Esc，遇到 `MAC_GUI_ERROR_7_0` 先检查屏幕是否锁定。

相关记录见 [Turtle 开发要点](/blog/turtle-开发要点) 中的「Toolbar 图标修复记录」和「Toolbars 面板空白修复记录」。

### Rhino 9 的 turtleMain 缺图标，或多出关不掉的空容器

从 Windows 版 Rhino 8 迁移时，部分按钮图标只保存在用户覆盖文件里。单独复制 RUI 会漏掉它们。把覆盖文件里的三个 SVG 合回新版 RUI 后，`turtleMain` 恢复到 28 个按钮。验收时既要对照图标，也要逐项检查左右键宏。

如果看见 `'Container' Container is empty`，先确认主工具列是否已经正常显示。当时查到一个已释放、标签数为零的容器，浮窗却还留在屏幕上。只隐藏这个空浮窗就能恢复当前界面，后续启动仍可能复现。**不要直接删除整份 `containers.xml`**，里面还保存着其他工具列的位置。

## Turtle 从 Rhino 8 迁到 Rhino 9

### 启动时提示插件导入失败

Turtle 1.2.6 的程序集已经加载，Rhino 却读不到插件 ID，命令也没有注册。检查发现插件类有 GUID，程序集缺少对应的 GUID。

1.2.7 在 `Properties/AssemblyInfo.cs` 补上程序集级的 `Guid`，与插件类和安装包使用同一个 ID。构建时核对三处标识，安装后连续启动两次，确认插件 ID 可读、六个命令均已注册。排查时可以先在命令行输入 `TurtleRun`，如果命令本身都找不到，先查插件注册和实际启用的版本。

### 图标能点，脚本或材质宏却不执行

- **脚本按钮**。这次把 35 个脚本的入口统一到 `TurtleRun`，由它通过 `_-ScriptEditor _Run` 启动 Python 3 脚本。排查时先确认命令已注册，再查启动文件指向的绝对路径和脚本日志，避免仍在使用 Rhino 8 的脚本目录。
- **材质按钮**。例如旧宏通过 `_-Materials` 的选项顺序导入 `Color_255_201_14_A0`。迁移后用 `TurtleApplyMaterial` 按名称查找材质。材质库里有 117 份 `.rmtl`，对应 68 条按钮宏，两个数量不需要相等。

Materials 面板提示当前模型没有材质时，先看材质库目录里是否有目标文件。再在空白模型中选一个测试物体，点击按钮，分别检查材质是否进入当前模型、物体是否已应用它。这样就能区分文件缺失、名称不匹配和赋材质失败。

## Grasshopper 的 pOd 插件

### 先按症状判断

Rhino 8 最初只剩 `pOd_Animation`，主标签消失，启动时没有提示。迁到 Rhino 9 后，又遇到两个标签都不见和启动报错。三个现象需要分开查。

| 看到的现象 | 优先检查 |
| --- | --- |
| 只剩动画标签，主标签没有出现 | 是否有启用中、没有 MAC 地址的虚拟网卡 |
| 两个标签都不见，命令历史有 `__a64data` | Rhino 实际使用的 .NET 版本 |
| 弹出 `Priority: AssemblyPriority` | 展开详情，确认是否提到 `System.Management` |
| 文件加载了，标签和工具条却都没有 | 新开一个 Rhino 窗口，等启动完成再运行 Grasshopper，核对组件注册情况 |

**本机目前的用法**是用带 `/netcore-8` 参数的快捷方式启动 Rhino 9，等命令行可以操作，再运行 `Grasshopper`。确认 `pOd`、`pOd_Animation` 和工具条都出现后，再打开项目。若已有文件提示缺少组件，先不要覆盖保存。

### Rhino 8 和 9 只剩动画标签

最初和同事对比过，插件文件的 MD5 相同，系统、Rhino、.NET 版本和 GH 设置也一致。后来发现本机有一块名为 `NodeBabyLink` 的 WireGuard 虚拟网卡，处于启用状态，却没有 MAC 地址。它来自节点小宝，即使没有打开客户端，后台服务仍会启动。

在 Windows PowerShell 中可以先做只读检查。

```powershell
Get-NetAdapter -IncludeHidden |
    Where-Object { $_.Status -eq 'Up' -and -not $_.MacAddress } |
    Select-Object Name, InterfaceDescription, Status

Get-Service -Name NodeBabyLinkService -ErrorAction SilentlyContinue
```

在同一份 Rhino 9 测试副本中，固定 .NET 8 和 Windows 版依赖，只改变节点小宝服务状态，每次都重新启动 Rhino 和 GH。

| 节点小宝服务 | pOd 主库注册数 | 动画库注册数 |
| --- | ---: | ---: |
| 运行中 | 0 | 77 |
| 停止后 | 267 | 77 |

这个对照支持节点小宝的虚拟网卡与主标签缺失有关。旧笔记推测 pOd 读取空 MAC 后在 `PriorityLoad` 阶段中止，插件内部过程没有直接验证。表中是注册数，包含隐藏和旧版组件。

我已经不用节点小宝，所以卸载了它，保留 Clash Verge、实体网卡和共享驱动。仍在用远程组网时，先确认当前连接、远程桌面和共享文件是否依赖这条隧道。只在本机且允许中断时，临时停止对应服务做对照，测完恢复。**不要按 `WireGuard Tunnel` 这个通用描述批量禁用网卡。**

### Rhino 9 两个标签都不见

本次测试使用 Windows 版 Rhino 9 `9.0.26300.09401` 和 pOd `2024.6.1.1`。先检查共享目录 `%APPDATA%\Grasshopper\Libraries\pOd\`，确认三个 `.gha` 和配套 DLL 在同一目录，避免再复制一套到其他加载目录。

```text
pOd_GH_Component(Core).gha
pOd_GH_Animation(Core).gha
pOd_GH_Button(Core).gha
EPPlus.dll
```

默认 .NET 10.0.2 下，三个模块都出现过 `Enclosing type(s) not found for type '__a64data'`。即使 GH 加载错误列表为空，命令历史里仍可能有这条信息。

本机已安装 .NET 8 桌面运行时。我复制了一份 Rhino 9 快捷方式，在目标路径的右引号后加空格和启动参数，保留原快捷方式。

```text
"E:\Program Files\Rhino 9\System\Rhino.exe" /netcore-8
```

安装位置不同就改成自己的路径。这个参数只影响从该快捷方式启动的进程，详见 [Rhino 的 .NET 运行时说明](https://www.rhino3d.com/docs/guides/netcore/)。

### .NET 8 启动时弹出 System.Management 错误

展开 Grasshopper Loading Errors 中的 `Priority: AssemblyPriority`，当时的完整提示是 `System.Management currently is only supported for Windows desktop applications.`。关闭提示后，有时仍能使用部分组件和工具条。

问题出在同名依赖的加载路径。以下路径都相对于 Rhino 9 安装目录的 `System\netcore\`。

| 路径 | 本机观察 |
| --- | --- |
| `System.Management.dll` | .NET 8 最初加载的通用版本，调用时出现平台错误 |
| `runtimes\win\lib\net8.0\System.Management.dll` | Rhino 随附的 Windows 实现，加载后该错误消失 |

**以下是这个构建的修复记录。** 先在独立副本验证，再备份正式安装的 `dotnetstart.8.deps.json`。从同一构建的 `dotnetstart.10.deps.json` 取出 `System.Management/10.0.0` 和 `System.CodeDom/10.0.0` 的条目，分别补入 .NET 8 清单的对应 `targets` 和 `libraries` 节点，保留 Windows 的 `runtimeTargets`。没有替换 DLL，也没有修改 pOd 文件。

这份清单会影响本机所有以 .NET 8 启动的 Rhino 9 会话。要撤销时，保存工作并退出所有 Rhino 9 窗口，确认构建未变，再用同版本的 `dotnetstart.8.deps.json.original` 恢复原文件。Rhino 升级后应重新核对依赖，别直接覆盖新版清单。

### 如何确认修复生效

2026-12-25 在正式安装的 Rhino 9 和 .NET 8.0.17 上复测。一次随 Rhino 启动立即打开 GH，三个文件都已读入，组件注册数却为零。之后分步启动，连续两次都通过了以下检查。启动时机是否是唯一因素，仍需更多测试。

- **看标签和工具条**。主库、动画库和 Button 都已注册，主库有 178 个非隐藏组件，动画库有 50 个。工具条按钮可见，GH 加载异常为零。
- **试主组件**。给 `pOd_Format Point` 输入点 `(1.25, 2.5, 3.75)`，把 `Digit` 设为 2，输出应为 `1.25,2.5,3.75`。
- **试动画组件**。把 `pOd_Random Colors` 的 `Count` 设为 3，检查输出是否有三个颜色值。颜色本身每次可以不同。

这两项试算覆盖了主库和动画库的代表功能。常用项目还应另存副本复核，尤其是依赖第三方电池的定义。
