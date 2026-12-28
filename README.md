> [!IMPORTANT]
> **原作者 [IRmsk](https://github.com/IRmsk) · 原项目 [IRmsk/pace-forge](https://github.com/IRmsk/pace-forge)**
>
> 请先读原作者的[免责声明](https://github.com/IRmsk/pace-forge#免责声明)和[使用者的义务](https://github.com/IRmsk/pace-forge#使用者的义务)。登录、轨迹生成和实际提交由原项目的控制台提供。本仓库独立维护 Windows 启动器，不代表原作者或运动世界校园。
>
> **仅限本人账号与规则允许的学习、测试场景。** 即使得到他人同意，也不要替他人提交。禁止收费代跑、转售和干扰服务。运行会影响真实账号，请先确认学校或单位的规定。

# Pace Forge Multi Runner

**一次启动，按顺序提交本人多个账号的运动数据。** 选好要启用的账号后，双击 `start.cmd`，启动器会逐个检查今天的记录、剩余额度和冷却时间。已经完成的自动跳过，有提醒的停下来等你决定，每条结果都能单独查看。

**[下载 Windows x64 一键运行包 · v1.0.0](https://github.com/ikun258825/pace-forge-multi-runner/raw/refs/heads/windows-builds/pace-forge-multi-runner-v1.0.0-windows-x64.zip)**　[校验文件与构建说明](https://github.com/ikun258825/pace-forge-multi-runner/tree/windows-builds)

[下载源码 ZIP](https://github.com/ikun258825/pace-forge-multi-runner/archive/refs/heads/main.zip) · [首次配置](#首次配置) · [提交前确认](#提交前确认) · [原作者仓库](https://github.com/IRmsk/pace-forge)

![Windows 一键运行窗口，显示三个启用账号、一个停用账号和可取消的倒计时](docs/launcher.png)

*截图来自隔离测试，账号和端口均为示例。*

## 一键运行时会发生什么

假设你为三个账号各设置了每天一次的目标。

| 账号 | 检查结果 | 启动器的处理 |
| --- | --- | --- |
| 示例甲 | 今天已经有一条记录 | 跳过，不再追加 |
| 示例乙 | 实时上限返回 0，配置中有已核实的回退值 | 预检通过后，弹窗显示本次里程和上限来源，等待你选择 |
| 示例丙 | 尚未完成，仍在冷却 | 等待冷却结束，重新检查，符合条件后再提交、核验 |

账号按配置顺序执行。你也可以只选其中一个。处理结束时，程序会尝试切回开始时的账号。**运行中请勿手动切号或同时打开另一份任务。**

## 首次配置

需要 **Windows x64、Node.js 22.12 或更高版本、.NET Framework 4.x 的 WPF**。图形窗口从 Node.js 默认安装目录或本程序目录寻找 `node.exe`。不需要安装 npm 依赖。

- **Windows 下载包**内含由[对应源码](https://github.com/ikun258825/pace-forge-multi-runner/tree/a4ab49ea6b35f5a92cf867aa973aa5b8d636a7a3)编译的未签名 `PaceForgeRunner.exe`。解压后可以直接使用，下方第 4 步无须编译。
- **源码 ZIP**不含可执行文件，首次构建还需要 .NET Framework 的 C# 编译器和允许本地构建的 PowerShell 环境。

当前只适配本机 **`pace-forge-desktop.exe` v0.2.1**，要求控制台提供对应的本地 HTTP 接口。本仓库不附带原客户端、登录信息或可提交的路线。原项目的其他版本和普通 Web 控制台可能使用不同接口。

1. **完整解压到可写目录。** 第一次双击 `start.cmd` 会从[配置模板](config.example.json)生成本地 `config.json`，然后退出。两个示例账号默认停用，示例计划仅供检查文件结构。
2. **只编辑本地配置。** 把模板里的示例换成本人的账号和已有进度文件。建议把私人文件放在仓库外，`progressFile` 也支持相对 `config.json` 的路径。确认信息无误后，将所需账号的 `enabled` 改为 `true`。
3. **打开原生控制台。** 从 Windows 资源管理器双击桌面上的原生程序，确认对应账号已登录。先在下方命令行做一次本地检查和预检。
4. **开始运行。** 再次双击 `start.cmd`。缺少启动器时会先在本机编译。就绪后有 **8 秒**可取消倒计时。倒计时结束后，会对符合条件的账号发起真实提交。只想手动操作时，直接打开已编译的 `PaceForgeRunner.exe`。

### 配置速查

| 字段 | 含义 |
| --- | --- |
| `name`、`id` | 名称可用本地别名。ID 填控制台的数字账号 ID 字符串，须与进度文件一致 |
| `enabled`、`runsPerDay` | 是否启用、上海日期当天的目标总次数。重复运行时会先扣除已有次数 |
| `kind`、`progressFile` | `stadium` 读取 [progress.json 的 cleanPlan 结构](examples/a/progress.json)。`outdoor` 还要核对同目录的 `routes-manifest.json`、`routes/run-XX.json` 和完成记录，已用路线不再使用 |
| `fallbackCapM`、`capSource` | 经本人核实的回退上限（米）和来源。记分跑优先使用实时正值，仅在 `dailyCapM=0` 时回退并提醒。示例数值不代表实际规则 |
| `strictNoWarnings` | 全局开关。设为 `true` 将禁止自动提交，仍可预检。实际运行可能产生预检时看不到的新告警 |

不要在配置里填写密码、令牌或手机号。请保留模板的保守默认设置，不要把示例坐标或示例额度当成自己的数据。缺少可核实的进度、上限或账号信息时，先保持停用。

## 提交前确认

![警告确认窗口，提供停止本轮、跳过此账号和仅本次提交三个选项](docs/warning.png)

图形窗口在预检通过且存在可确认的提醒时暂停。**不选就不提交。** 选择「仅本次提交」后，程序还会复核账号、日期、记录和额度。选择「跳过此账号」会继续下一个，选择「停止本轮」、关闭弹窗或按 Esc 会结束本轮。

- **预检不通过、服务端拦截、今日记录无法可靠核实**时，程序不会提供强行提交选项。只有本地预检可按配置重试，实际提交不会自动重发。
- **请求已发出但没收到记录编号**时，本轮立即停止。下次运行先比对该账号的新增记录、距离和轨迹时间，不能唯一确认就只暂停这个账号，其他账号可继续。
- **提交后才出现的告警**会保留在回执中。已发出的请求无法通过关闭弹窗或停止任务撤回。核验通过也不代表最终成绩已经认定。

## 检查、回执与故障处理

在解压目录打开 PowerShell，以下命令都不会提交记录。预检可能临时切换账号。

```powershell
node index.mjs --config config.example.json --check-config
node index.mjs --check-config
node index.mjs --diagnose
node index.mjs --plan-only
```

需要逐条确认时请用图形窗口。命令行的 `node index.mjs --all` 会执行真实任务，没有交互弹窗。用 `node index.mjs --help` 查看单账号、指定配置和待确认记录核对选项。

| 遇到的情况 | 接下来怎么做 |
| --- | --- |
| 控制台未就绪 | 核对版本、窗口和启动方式，再点「重新检测」。程序只连接当前用户的本机回环端口 |
| HTTP 502、响应不是合法 JSON、今日汇总异常 | 在原生控制台确认记录是否可读，再用「检查记录」只读查询当前账号。不要把查询失败当成今天没有记录 |
| 需要中途退出 | 点「安全停止」或在命令行按一次 Ctrl+C，等待在途请求和恢复操作结束 |
| 提示任务锁占用 | 先检查是否仍有窗口或命令行任务在运行。如果此前异常退出，请核对 `control.lock` 里的进程号，确认进程已退出、没有其他任务且已检查控制台状态后，才可将该锁文件移到备份目录。不要改动账号台账 |
| 需要查结果 | 点「查看回执」或打开 `submissions/YYYY-MM-DD/`。本机去重和待确认状态保存在 `%LOCALAPPDATA%\pace-forge-cli`，请勿删除它来强行重跑 |

**保护隐私**　回执仍可能含账号、时间及位置。不要把 `config.json`、真实进度文件、路线、会话、回执或未脱敏截图提交到仓库或 Issue。

<details>
<summary>本地构建和模拟测试</summary>

```powershell
node --test --test-concurrency=1
powershell.exe -NoProfile -File .\launcher\build.ps1
node .\launcher\check-window.mjs
```

测试使用临时目录和模拟服务，不需要真实账号。运行窗口测试前先关闭启动器。测试覆盖重复运行、告警确认、断线后核对、切换账号、恢复设置和倒计时取消。模拟结果不能证明线上服务当前可用。

</details>

## 原作者、许可与责任

请优先查看 [IRmsk/pace-forge](https://github.com/IRmsk/pace-forge) 的[许可范围](https://github.com/IRmsk/pace-forge#开源许可)与[第三方声明](https://github.com/IRmsk/pace-forge/blob/main/THIRD-PARTY.md)。上游主体采用 MIT 许可，部分文件另受 CC BY-NC 4.0 约束。本仓库保留了[上游 MIT 许可原文](docs/pace-forge-MIT.txt)及 `Copyright (c) 2026 IRmsk`，未打包上游 Rust 源码或二进制。该许可副本仅用于说明上游作品的授权范围。

> **再次感谢原作者 [IRmsk](https://github.com/IRmsk) 和 [pace-forge](https://github.com/IRmsk/pace-forge) 的贡献者。**
>
> 本启动器的多账号调度、弹窗和回执逻辑由本仓库独立维护。相关问题请在[本仓库反馈](https://github.com/ikun258825/pace-forge-multi-runner/issues)，请勿要求原作者为本工具提供支持或承担责任。
>
> 仅限本人在规则允许的场景使用。不得替他人提交、收费代跑或转售。记录被拒、账号受限、成绩或纪律后果均需自行承担。若不接受[原作者的使用说明与风险提示](https://github.com/IRmsk/pace-forge#免责声明)，请勿使用。
