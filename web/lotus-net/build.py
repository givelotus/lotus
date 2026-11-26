"""Build the private, static review site with Python's standard library."""
from pathlib import Path
from shutil import copytree
from html import escape

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / "dist"
PAGES = {"": "Home", "get-started": "Get started", "wallets": "Wallets",
         "learn": "Learn", "build": "Build", "downloads": "Downloads",
         "build/documentation": "Documentation",
         "build/documentation/legacy-releases": "Legacy releases"}


def navigation(current):
    links = []
    for path in ("wallets", "learn", "build", "downloads", "get-started"):
        active = ' aria-current="page"' if path == current else ""
        links.append(f'<a href="/{path}/"{active}>{PAGES[path]}</a>')
    return "".join(links)


def render(path, title):
    body = (ROOT / "pages" / f"{path or 'home'}.html").read_text()
    page_class = "article" if path else "home"
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>{escape(title)} · Lotus</title>
<link rel="icon" href="/assets/lotus-icon.png"><link rel="stylesheet" href="/assets/style.css"></head>
<body><a class="skip" href="#content">Skip to content</a>
<header><div class="bar"><a class="brand" href="/" aria-label="Lotus home"><img alt="Lotus" src="/assets/lotus-primary.png"></a>
<nav aria-label="Main">{navigation(path)}</nav></div></header>
<main id="content" class="{page_class}">{body}</main>
<footer><div class="bar"><a class="brand" href="/"><img alt="Lotus" src="/assets/lotus-primary.png"></a>
<a href="/downloads/">Downloads</a><a href="/build/">Build with Lotus</a></div></footer></body></html>"""


if __name__ == "__main__":
    copytree(ROOT / "assets", OUTPUT / "assets", dirs_exist_ok=True)
    for path, title in PAGES.items():
        target = OUTPUT / path
        target.mkdir(parents=True, exist_ok=True)
        (target / "index.html").write_text(render(path, title))
