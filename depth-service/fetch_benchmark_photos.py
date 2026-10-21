"""Download the real-photograph benchmark set from Wikimedia Commons.

    .venv/Scripts/python fetch_benchmark_photos.py

Every photo is a Commons "Quality image" under a free licence. Each one is
chosen to stress a failure mode this project has actually shipped (see
docs/项目架构总览.md), not for variety's sake. Licence, author and source page
are written to verification/photos/SOURCES.json — CC BY / BY-SA require that
attribution travels with the file.

Files are fetched as 1280px-wide thumbnails: the pipeline works at <= 1024px,
so full-resolution originals (often 20+ MB) would only cost bandwidth.
"""

import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

UA = "image-to-spatial-scene-depth-benchmark/0.1 (local research; https://commons.wikimedia.org)"
API = "https://commons.wikimedia.org/w/api.php"
OUT = Path(__file__).resolve().parent.parent / "verification" / "photos"

# slug, search query, title prefix, what the photo is here to catch
MANIFEST = [
    ("portrait", "portrait woman balaclava", "Portrait of a young woman wearing a gray balaclava",
     "人像近景：头发/织物软边，前景占画面大头 → 大面积遮挡补全"),
    ("living-room", "living room interior", "Living room of a typical rural house in northeast Brazil",
     "室内：平整墙面与家具轮廓，测缓坡误裁与家具边缘"),
    ("street", "Cape Town Wale Street", "Cape Town (ZA), Wale Street -- 2024 -- 3544",
     "街景：长纵深透视 + 行人与车辆轮廓"),
    ("night-street", "Copenhagen night", "Copenhagen, Kødbyen by night, September 2022",
     "夜景：大面积暗区 —— 「暗 = 远」偏差的主战场"),
    ("octopus", "octopus vulgaris", "Octopus vulgaris 03",
     "章鱼：暗色眼睛 / 吸盘被读成远景（P10 原始病例同类）"),
    ("strawberries", "strawberries", "Organic-strawberries Canada",
     "草莓：阴影边缘被划进背景层 → 补全带红描边（P10 同类）"),
    ("cat", "domestic cat face", "Domestic Cat Face Shot",
     "猫脸特写：毛发软边 + 胡须细结构"),
    ("kitchen", "grandmother traditional kitchen", "Grandmother preparing food inside traditional kitchen",
     "暗室内 + 人物：低照度、多深度层交错"),
    ("forest-path", "Goldbach forest path", "Goldbach, forest path at Gartenberg",
     "林间小路：树干细结构、叶片高频纹理、天空空洞"),
    ("bicycle", "parked bicycle Amsterdam", "Parked bicycle with graffitied building facade",
     "自行车：辐条/车架细结构贴着平墙，墙面涂鸦测纹理拷贝"),
    ("supermarket", "Metro supermarket", "Metro (supermarket) 02",
     "超市货架：繁杂场景中大量小深度跳变（P3b/P3c 同类）"),
    ("girl-dog", "girl hugging her dog golden hour", "Human–canine friendship - girl hugging her dog",
     "人 + 狗逆光：竖幅、强逆光暗部、毛发"),
    ("flower-macro", "Passiflora caerulea makro", "Passiflora caerulea (makro close-up)",
     "微距花：浅景深虚化背景，测失焦区深度与花丝细结构"),
]


def api(params):
    url = API + "?" + urllib.parse.urlencode({"format": "json", **params})
    for attempt in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30) as r:
                return json.load(r)
        except urllib.error.HTTPError as error:
            if error.code != 429:
                raise
            time.sleep(5 * (attempt + 1))
    raise RuntimeError("Commons API 持续返回 429")


def find(query, prefix):
    data = api({
        "action": "query", "generator": "search", "gsrnamespace": 6, "gsrlimit": 20,
        "gsrsearch": f"{query} filetype:bitmap incategory:Quality_images",
        "prop": "imageinfo", "iiprop": "url|size|extmetadata", "iiurlwidth": 1280,
    })
    for page in (data.get("query", {}).get("pages") or {}).values():
        if page["title"][len("File:"):].startswith(prefix):
            return page
    raise LookupError(f"没找到标题以 {prefix!r} 开头的图（查询 {query!r}）")


def strip_html(text):
    return re.sub(r"<[^>]+>", "", text or "").strip()


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    OUT.mkdir(parents=True, exist_ok=True)
    sources_path = OUT / "SOURCES.json"
    sources = json.loads(sources_path.read_text("utf-8")) if sources_path.exists() else {}

    for slug, query, prefix, purpose in MANIFEST:
        target = OUT / f"{slug}.jpg"
        if target.exists() and slug in sources:
            print(f"  skip  {slug}（已存在）")
            continue
        page = find(query, prefix)
        info = page["imageinfo"][0]
        meta = info.get("extmetadata", {})
        request = urllib.request.Request(info["thumburl"], headers={"User-Agent": UA})
        with urllib.request.urlopen(request, timeout=60) as r:
            target.write_bytes(r.read())
        sources[slug] = {
            "file": target.name,
            "title": page["title"],
            "page": info["descriptionurl"],
            "license": meta.get("LicenseShortName", {}).get("value"),
            "licenseUrl": meta.get("LicenseUrl", {}).get("value"),
            "artist": strip_html(meta.get("Artist", {}).get("value")),
            "originalSize": [info["width"], info["height"]],
            "purpose": purpose,
        }
        print(f"  ok    {slug:14s} {target.stat().st_size // 1024:5d} KB  {sources[slug]['license']}  {page['title']}")
        sources_path.write_text(json.dumps(sources, ensure_ascii=False, indent=2) + "\n", "utf-8")
        time.sleep(2)  # Commons rate-limits bursts (429)

    print(f"\n{len(sources)} 张照片在 {OUT}")


if __name__ == "__main__":
    main()
