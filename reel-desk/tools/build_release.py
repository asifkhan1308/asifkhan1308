"""Build the customer ZIP and verify it from a clean extraction.

Usage: python tools/build_release.py [dist-dir]
Writes <dist>/ETERNLDRAFT-Reel-Desk-<version>.zip, then extracts it to a fresh temporary folder and runs
test_smoke.py from there, so what ships is exactly what was tested.
"""
import hashlib
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = re.search(r'VERSION = "([^"]+)"', (ROOT / "app.py").read_text(encoding="utf-8"))[1]
NAME = f"ETERNLDRAFT-Reel-Desk-{VERSION}"
FILES = ["app.py", "engine.py", "analysis.py", "captions.py", "workspace.py", "jobs.py", "transcribe.py",
         "Start-Reel-Desk.bat", "Start-Reel-Desk.sh", "Start-Reel-Desk.command",
         "Install-FFmpeg.bat", "Install-FFmpeg.ps1", "Enable-Transcription.bat", "Enable-Transcription.sh",
         "README.md", "CHANGELOG.md", "LICENSE.txt", "THIRD-PARTY.md", "QA.md",
         "make_sample.py", "test_smoke.py", "test_browser.mjs"]
WEB = ["index.html", "app.js", "app.css", "guide.html", "icon.svg"]
SKILL = "skill/reel-desk-copy"
SKILL_FILES = ["SKILL.md", "README.md", "scripts/_report.py", "scripts/brief.py", "scripts/sheet.py",
               "examples/report.json", "examples/copy.json", "examples/posting-sheet.md", "examples/posting-sheet.csv"]
EXECUTABLE = {".sh", ".command"}
CRLF = {".bat", ".ps1"}


def main(dist):
    dist = Path(dist).resolve()
    dist.mkdir(parents=True, exist_ok=True)
    sample = ROOT / "samples" / "Reel-Desk-Sample.mp4"
    subprocess.run([sys.executable, str(ROOT / "make_sample.py"), str(sample)], check=True)
    entries = [(ROOT / f, f) for f in FILES] + [(ROOT / "web" / f, f"web/{f}") for f in WEB] + \
              [(sample, "samples/Reel-Desk-Sample.mp4"), (sample.with_suffix(".srt"), "samples/Reel-Desk-Sample.srt")] + \
              [(ROOT / SKILL / f, f"{SKILL}/{f}") for f in SKILL_FILES]
    out = dist / f"{NAME}.zip"
    out.unlink(missing_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for src, arc in entries:
            data = src.read_bytes()
            if src.suffix in CRLF:
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            info = zipfile.ZipInfo(f"{NAME}/{arc}", date_time=(2026, 12, 21, 9, 0, 0))
            info.compress_type = zipfile.ZIP_STORED if src.suffix == ".mp4" else zipfile.ZIP_DEFLATED
            info.external_attr = ((0o755 if src.suffix in EXECUTABLE else 0o644) | 0o100000) << 16
            info.create_system = 3  # Unix, so the permission bits above are honoured by unzip and macOS
            z.writestr(info, data)
    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    (dist / f"{NAME}.zip.sha256").write_text(f"{digest}  {out.name}\n")
    print(f"built {out} ({out.stat().st_size / 1e6:.1f} MB) sha256 {digest}")

    # The Claude skill also ships on its own, as the folder Claude expects inside a ZIP.
    skill_zip = dist / "reel-desk-copy-skill.zip"
    skill_zip.unlink(missing_ok=True)
    with zipfile.ZipFile(skill_zip, "w", zipfile.ZIP_DEFLATED) as z:
        for f in SKILL_FILES:
            info = zipfile.ZipInfo(f"reel-desk-copy/{f}", date_time=(2026, 12, 21, 9, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            z.writestr(info, (ROOT / SKILL / f).read_bytes())
    with zipfile.ZipFile(skill_zip) as z:
        assert z.testzip() is None and "reel-desk-copy/SKILL.md" in z.namelist()
        head = z.read("reel-desk-copy/SKILL.md").decode()
        assert head.startswith("---\nname: reel-desk-copy\ndescription: "), "SKILL.md front matter"
    print(f"built {skill_zip}")

    with tempfile.TemporaryDirectory(prefix="reeldesk release ") as tmp:
        with zipfile.ZipFile(out) as z:
            bad = z.testzip()
            assert bad is None, f"corrupt member {bad}"
            z.extractall(tmp)
        app = Path(tmp) / NAME
        for f in ("Start-Reel-Desk.sh", "Start-Reel-Desk.command", "Enable-Transcription.sh"):  # extractall drops modes
            (app / f).chmod(0o755)
        assert (app / "Start-Reel-Desk.bat").read_bytes().count(b"\r\n") > 10, "bat must be CRLF"
        assert not list(app.rglob("__pycache__")) and not (app / "workspace").exists()
        print("verifying the extracted release…")
        subprocess.run([sys.executable, "test_smoke.py"], cwd=app, check=True)
        check = subprocess.run(["sh", "Start-Reel-Desk.sh", "--check"], cwd=app, capture_output=True, text=True)
        print(check.stdout.strip().splitlines()[-1])
        assert check.returncode == 0
    print(f"release verified: {out}")
    return out


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else ROOT / "dist")
