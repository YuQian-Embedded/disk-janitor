#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Claude-DiskDupes 每周日夜间查重任务入口 (无窗口静默后台运行).
约束: 白天 (08:00-22:00) 禁跑 + 全屏游戏自动避让。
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
    "dupes",
    "--roots",
    "C:\\,E:\\",
    "--min-mb",
    "100",
    "--threads",
    "4",
    "--yes",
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
            print(f"[{now.strftime('%H:%M:%S')}] 白天时段 (08:00-22:00) 严格禁止自动查重，自动跳过。")
            sys.exit(0)
        if in_game_mode():
            print(f"[{now.strftime('%H:%M:%S')}] 检测到全屏游戏运行中，自动避让跳过。")
            sys.exit(0)

    res = subprocess.run(ARGS, capture_output=True, creationflags=CREATE_NO_WINDOW)
    sys.exit(res.returncode)
