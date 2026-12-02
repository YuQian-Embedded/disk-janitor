#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Claude-DiskClean 夜间日常低风险清理任务入口 (无窗口静默后台运行).
约束:
1. 白天时段 (08:00 - 22:00) 严格禁止自动清理
2. 若当前正处于全屏游戏模式 (SHQueryUserNotificationState)，静默延迟跳过，不抢磁盘 I/O
"""
import ctypes
import datetime
import shutil
import subprocess
import sys
from pathlib import Path

NODE = shutil.which("node") or r"D:\NodeJS\node.exe"
SCRIPT = str(Path(__file__).resolve().parent.parent / "src" / "index.ts")
ARGS = [
    NODE,
    SCRIPT,
    "clean",
    "--drives",
    "C",
    "--yes",
    "--below-gb",
    "25",
    "--push",
]

CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)


def in_game_mode() -> bool:
    try:
        state = ctypes.c_int(0)
        if ctypes.windll.shell32.SHQueryUserNotificationState(ctypes.byref(state)) == 0:
            return state.value in (2, 3, 4)
    except Exception:
        pass
    return False


if __name__ == "__main__":
    now = datetime.datetime.now()
    if "--force" not in sys.argv:
        if 8 <= now.hour < 22:
            print(f"[{now.strftime('%H:%M:%S')}] 白天时段 (08:00-22:00) 严格禁止自动清理，自动跳过。")
            sys.exit(0)
        if in_game_mode():
            print(f"[{now.strftime('%H:%M:%S')}] 检测到全屏游戏运行中，自动避让跳过。")
            sys.exit(0)

    res = subprocess.run(ARGS, capture_output=True, creationflags=CREATE_NO_WINDOW)
    sys.exit(res.returncode)
