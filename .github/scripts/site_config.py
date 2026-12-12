"""Write public hosting identity into the deployment artifact, never credentials."""
import hashlib
import json
import os
import re
from pathlib import Path

VERSIONED_ASSET = re.compile(
    r"""(?P<prefix>\b(?:src|href)=["']\./)(?P<asset>[A-Za-z0-9_-]+\.(?:css|js))"""
    r"""\?v=[A-Za-z0-9_.-]+(?P<quote>["'])"""
)


def stamp_assets(web):
    """Version first-party JS/CSS by deployed contents on every Pages build."""
    digests = {}
    for name in ("index.html", "guide.html"):
        page = web / name
        original = page.read_text(encoding="utf-8")

        def version(match):
            name = match["asset"]
            if name not in digests:
                digests[name] = hashlib.sha256((web / name).read_bytes()).hexdigest()[:16]
            return f"{match['prefix']}{name}?v={digests[name]}{match['quote']}"

        rendered = VERSIONED_ASSET.sub(version, original)
        if rendered != original:
            page.write_text(rendered, encoding="utf-8", newline="\n")


def site_config(repository, branch):
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repository) or not branch or len(branch) > 255:
        raise ValueError("Invalid deployment repository identity")
    return {"version":1,"repository":repository,"branch":branch,"upstream":"mango6i/iOSForge"}

if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    data = site_config(os.environ["GITHUB_REPOSITORY"], os.environ.get("IOSFORGE_DEFAULT_BRANCH") or "main")
    stamp_assets(root / "web")
    (root/"web/repository.json").write_text(json.dumps(data,ensure_ascii=False)+"\n",encoding="utf-8")
