# 家庭积分商城

家长在手机浏览器里发布任务、处理申请、管理商品和交付。孩子在手机或 iPad 浏览器里提交任务、申请积分、兑换奖励和查询余额。

## 首次部署

在项目所在的 WSL 中运行以下命令。服务需要 Node.js 24.15 或更新的 Node.js 24 版本。

```bash
cd /home/alfnoso/projects/points_mall
npm ci
npm run setup
npm test
```

初始用户名为 `parent1`、`parent2`、`child1`、`child2`。家长从下拉列表选择账号，再输入密码，初始密码保存在 `data/initial-accounts.txt`。孩子选中自己的账号即可进入。两端都可点右上角头像或名字查看用户信息，点「编辑」修改头像、昵称或用户名，点「切换」选择另一位家长或孩子。家长保存修改时需输入当前密码，切换时需输入目标账号的密码。再次执行 `npm run setup` 会保留已有账号和账本。

用安装了该 WSL 发行版的 Windows 用户，在普通 PowerShell 中安装登录启动任务。

```powershell
$deploy = '\\wsl.localhost\Ubuntu-24.04\home\alfnoso\projects\points_mall\deploy'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $deploy 'Install-Windows.ps1')
Invoke-RestMethod http://127.0.0.1:8766/api/health
```

连接家庭 Wi‑Fi 后，在**以管理员身份运行的 PowerShell** 中安装局域网规则。默认无线网卡接口名为 `WLAN`，运行 `Get-NetConnectionProfile` 可查看本机名称。

```powershell
$deploy = '\\wsl.localhost\Ubuntu-24.04\home\alfnoso\projects\points_mall\deploy'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $deploy 'Install-Lan.ps1') -InterfaceAlias WLAN
```

手机或 iPad 连接同一家庭 Wi‑Fi，用浏览器打开脚本输出的 `http://Windows局域网IP:8765`。登录后的 Windows 任务会在后台启动服务。电脑睡眠或关机时访问会中断。家庭 Wi‑Fi 使用 HTTP，登录流量未加密。

## 日常操作

- 家长从「积分任务」发布一次性、每天一次或每周一次的任务。按北京时间零点和周一零点切换周期，在「待办」处理任务提交和自主积分申请。
- 家长从「商品」上架实物或游戏时长，上传图片或选用内置配图。库存留空表示不限量，填零表示已兑完。孩子确认兑换后扣分，家长在「兑换交付」确认交付或取消退款。
- 「我的记录 → 积分流水」显示审批到账、兑换扣分和取消退分。家长可以在「用户」中新建孩子账号。

## 状态、备份和恢复

- Windows 任务计划程序中查看 `Family Points Shop` 和 `Family Points Shop LAN`。服务日志在 `data/server.log`，转发日志在 `%ProgramFiles%\FamilyPointsShop\lan.log`。
- SQLite 数据库位于 `data/mall.sqlite`，商品图片和头像也随数据库备份。备份可以在商城运行时创建，输出文件须是新文件。

```bash
npm run backup -- /path/to/points-backup.sqlite
npm run restore -- /path/to/points-backup.sqlite data/restored.sqlite
```

恢复命令会校验备份并生成一个独立数据库。要让商城使用它，先在 Windows 任务计划程序停止 `Family Points Shop`，在 WSL 项目目录执行 `bash deploy/run.sh --stop`，确认服务已经停止。将原来的 `data/mall.sqlite` 以及可能仍在的 `mall.sqlite-wal`、`mall.sqlite-shm` 一起归档，再把 `restored.sqlite` 移到 `data/mall.sqlite`，重新启动任务。

卸载自启动时向对应的安装脚本传入 `-Uninstall`。局域网任务的卸载也在管理员 PowerShell 中执行。
