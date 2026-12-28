> [!IMPORTANT]
> **原作者 [IRmsk](https://github.com/IRmsk) · 原项目 [IRmsk/pace-forge](https://github.com/IRmsk/pace-forge)**
>
> 这是独立维护的 Windows 启动器。使用前请阅读[上游免责声明及使用限制](https://github.com/IRmsk/pace-forge#免责声明)，仅在规则允许的场景使用本人账号。拒绝代他人提交、代跑收费或转售。

# Pace Forge Multi Runner · Windows x64 · v1.0.0

**[下载 Windows 一键运行包](https://github.com/ikun258825/pace-forge-multi-runner/raw/refs/heads/windows-builds/pace-forge-multi-runner-v1.0.0-windows-x64.zip)** · [查看对应源码](https://github.com/ikun258825/pace-forge-multi-runner/tree/a4ab49ea6b35f5a92cf867aa973aa5b8d636a7a3) · [配置和使用说明](https://github.com/ikun258825/pace-forge-multi-runner/blob/main/README.md)

一次启动后按顺序检查本人各账号的当日目标、里程和冷却时间。已完成的跳过，有可确认的提醒时暂停。可以只提交本条、跳过该账号或结束本轮。

1. 完整解压 ZIP 到可写目录。内含本地编译的未签名启动器、源码与停用示例，不含原客户端、Node.js 或真实账号。
2. 准备 Node.js 22.12+、Windows x64 的 .NET Framework 4.x 和对应的原生桌面控制台 v0.2.1。先双击 `start.cmd` 生成本地配置，这一步不会提交。
3. 阅读[主仓库说明](https://github.com/ikun258825/pace-forge-multi-runner#首次配置)，配置本人的账号和进度文件。若只想手动预检，直接打开 `PaceForgeRunner.exe`。
4. 完成配置后双击 `start.cmd`，若检查通过，8 秒可取消的倒计时结束后即进入真实运行。

### 文件校验

可以在下载目录的 PowerShell 中运行下面的命令，对比[校验文件](pace-forge-multi-runner-v1.0.0-windows-x64.zip.sha256)中的 SHA-256。

```powershell
Get-FileHash .\pace-forge-multi-runner-v1.0.0-windows-x64.zip -Algorithm SHA256
```

`88ee5218a3ab68c41dc616c881dd95c2ef81336a0e85698cba7f398a330a51ff`

> 感谢原作者 [IRmsk](https://github.com/IRmsk) 和 [pace-forge](https://github.com/IRmsk/pace-forge) 的贡献者。该包由本仓库独立构建，原作者无须为启动器提供支持或承担责任。请遵守原项目的[使用者义务](https://github.com/IRmsk/pace-forge#使用者的义务)，不得代他人提交或用于商业代跑。实际提交会影响记录和账号状态，相关风险由使用者自行承担。
