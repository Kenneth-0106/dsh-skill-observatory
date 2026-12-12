# -*- coding: utf-8 -*-
"""dsh-skill-observatory 安装器（幂等，可重复运行）

做四件事：
  1. 备份 ~/.dsh/profiles/desktop/package.json（带时间戳）
  2. dependencies 加 "dsh-skill-observatory": "link:<插件目录>"
  3. dsh.profile.bundles 追加 "dsh-skill-observatory"
  4. 建 node_modules/dsh-skill-observatory junction（不跑 pnpm，避免联网重装其它 16 个插件）

用法：
    python scripts\\install.py            # 安装/升级（幂等）
    python scripts\\install.py --dry-run  # 只看会改什么
    python scripts\\install.py --no-link  # 只改 package.json，不建 junction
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


def die(msg, code=1):
    print("[FAIL] " + msg)
    sys.exit(code)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-link", action="store_true")
    a = ap.parse_args()

    print("=" * 62)
    print("  dsh-skill-observatory 安装器")
    print("=" * 62)
    print("  插件目录: %s" % PLUGIN)
    print("  Profile : %s" % PROFILE)

    if not (PLUGIN / "lib" / "index.js").is_file():
        die("找不到 lib/index.js，插件目录不完整")
    if not PKG.is_file():
        die("找不到 profile 的 package.json：%s" % PKG)

    d = json.load(io.open(PKG, encoding="utf-8"))
    link_spec = "link:" + str(PLUGIN).replace("\\", "/")
    deps = d.setdefault("dependencies", {})
    bundles = d.setdefault("dsh", {}).setdefault("profile", {}).setdefault("bundles", [])

    old_dep = deps.get(NAME)
    has_bundle = NAME in bundles
    print()
    print("  计划改动：")
    print("    dependencies[%s]: %s → %s" % (NAME, old_dep or "(无)", link_spec))
    print("    bundles 追加: %s" % ("否（已存在）" if has_bundle else "是"))
    print("    junction: %s" % ("否（--no-link）" if a.no_link else ("否（已存在）" if NM_LINK.exists() else "是")))

    if a.dry_run:
        print()
        print("  [dry-run] 未做任何改动。")
        return

    # 1) 备份
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    bak = PKG.with_name("package.json.bak-observatory-" + ts)
    shutil.copy2(PKG, bak)
    print()
    print("  [1/3] 已备份 → %s" % bak.name)

    # 2) 改 package.json
    deps[NAME] = link_spec
    if not has_bundle:
        bundles.append(NAME)
    json.dump(d, io.open(PKG, "w", encoding="utf-8", newline="\n"), ensure_ascii=False, indent=2)
    io.open(PKG, "a", encoding="utf-8").write("\n")
    print("  [2/3] package.json 已更新（依赖 %d 个，bundles %d 项）" % (len(deps), len(bundles)))

    # 3) junction
    if a.no_link:
        print("  [3/3] 跳过 junction（--no-link）")
    elif NM_LINK.exists():
        print("  [3/3] junction 已存在，跳过")
    else:
        r = subprocess.run(["cmd", "/c", "mklink", "/J", str(NM_LINK), str(PLUGIN)],
                           capture_output=True, text=True)
        if r.returncode != 0:
            die("建 junction 失败（可能需要管理员？）：" + (r.stdout + r.stderr).strip())
        print("  [3/3] junction 已建 → %s" % NM_LINK)

    # 校验
    d2 = json.load(io.open(PKG, encoding="utf-8"))
    ok = (d2["dependencies"].get(NAME) == link_spec
          and NAME in d2["dsh"]["profile"]["bundles"]
          and (a.no_link or NM_LINK.exists()))
    print()
    print("  依赖数: %d · bundles: %d · junction: %s"
          % (len(d2["dependencies"]), len(d2["dsh"]["profile"]["bundles"]),
             "有" if NM_LINK.exists() else "无"))
    print("  自检: %s" % ("通过" if ok else "未通过"))
    print()
    print("  ✅ 完成。请【完全退出 DSH 再打开】以加载插件。")
    print("     验证：http://127.0.0.1:<GUI端口>/api/skill-observatory/health 应返回 ok:true")
    print("     侧边栏：右侧栏 tab 条 →「技能观测」页签")
    if not ok:
        sys.exit(2)


if __name__ == "__main__":
    main()
