# Disk space monitor

Run on Windows PowerShell. No Node.js, AI model, MCP client or background agent is needed.

```powershell
./Watch-DiskSpace.ps1
./Watch-DiskSpace.ps1 -Drives 'C,D' -Json
./Watch-DiskSpace.ps1 -MinFreeGiB 20 -MinFreePercent 10 -Record
```

A drive is low if either threshold is crossed. `-Record` writes space metrics to
`%LOCALAPPDATA%\disk-janitor\monitor\history.jsonl`. No file names are collected.

Optional scheduled monitoring

```powershell
./Install-DiskMonitor.ps1 -Drives 'C' -IntervalMinutes 30
./Install-DiskMonitor.ps1 -Uninstall
```

The task runs as the current user while signed in and displays a Windows notification
when a drive first becomes low. It does not delete files. Uninstalling the task retains
the local history. Keep the scripts in place while the task is installed.
