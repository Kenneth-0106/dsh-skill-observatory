# -*- coding: utf-8 -*-
"""dsh-skill-observatory 卸载器

做三件事：
  1. 备份 profile 的 package.json
  2. 从 dependencies 与 dsh.profile.bundles 移除本插件
  3. 删 node_modules/dsh-skill-observatory junction（只删链接，不动插件源码）

用法：
    python scripts\\uninstall.py            # 卸载
    python scripts\\uninstall.py --dry-run  # 只看会改什么
    python scripts\\uninstall.py --purge    # 连备份文件一起清掉
"""
import argparse
import io
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent
NAME = "dsh-skill-observatory"
PROFILE = Path(os.environ.get("USERPROFILE", str(Path.home()))) / ".dsh" / "profiles" / "desktop"
PKG = PROFILE / "package.json"
NM_LINK = PROFILE / "node_modules" / NAME


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--purge", action="store_true", help="连 package.json.bak-observatory-* 备份一起删")
    a = ap.parse_args()

    print("=" * 62)
    print("  dsh-skill-observatory 卸载器")
    print("=" * 62)

    if not PKG.is_file():
        print("[FAIL] 找不到 %s" % PKG)
        sys.exit(1)

    d = json.load(io.open(PKG, encoding="utf-8"))
    deps = d.get("dependencies", {})
    bundles = d.get("dsh", {}).get("profile", {}).get("bundles", [])
    in_deps = NAME in deps
    in_bundles = NAME in bundles

    print("  当前状态：dependencies=%s · bundles=%s · junction=%s"
          % ("有" if in_deps else "无", "有" if in_bundles else "无",
             "有" if NM_LINK.exists() else "无"))

    if not (in_deps or in_bundles or NM_LINK.exists()):
        print("\n  本插件未安装，无需卸载。")
        return

    if a.dry_run:
        print("\n  [dry-run] 将移除上述三项，未做改动。")
        return

    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    bak = PKG.with_name("package.json.bak-uninstall-" + ts)
    shutil.copy2(PKG, bak)
    print("\n  [1/3] 已备份 → %s" % bak.name)

    deps.pop(NAME, None)
    if NAME in bundles:
        bundles.remove(NAME)
    json.dump(d, io.open(PKG, "w", encoding="utf-8", newline="\n"), ensure_ascii=False, indent=2)
    io.open(PKG, "a", encoding="utf-8").write("\n")
    print("  [2/3] package.json 已移除本插件（依赖 %d 个，bundles %d 项）" % (len(deps), len(bundles)))

    if NM_LINK.exists() or NM_LINK.is_symlink():
        # junction 用 rmdir 删除，不会删除目标目录内容
        r = subprocess.run(["cmd", "/c", "rmdir", str(NM_LINK)], capture_output=True, text=True)
        print("  [3/3] junction 删除: %s" % ("OK" if r.returncode == 0 else "FAIL " + (r.stdout + r.stderr).strip()))
    else:
        print("  [3/3] junction 不存在，跳过")

    if a.purge:
        n = 0
        for f in PKG.parent.glob("package.json.bak-observatory-*"):
            f.unlink(missing_ok=True)
            n += 1
        print("  [purge] 清掉 %d 个本插件的安装备份" % n)

    print("\n  ✅ 已卸载。请【完全退出 DSH 再打开】使改动生效。")
    print("     插件源码仍在 %s（可重新 install.cmd 装回）" % PLUGIN)


if __name__ == "__main__":
    main()
