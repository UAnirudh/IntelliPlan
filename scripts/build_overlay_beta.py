import argparse
import json
from shutil import copyfileobj
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

def build(runtime: Path, desktop: Path, output: Path):
    desktop = desktop.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)

    with ZipFile(output, 'w', compression=ZIP_DEFLATED, compresslevel=2) as zf:
        # 1. Repackage trusted official electron win32 x64 zip
        # Assuming runtime is the path to the .zip file
        with ZipFile(runtime, 'r') as rf:
            for member in rf.infolist():
                # Skip resources/default_app.asar
                if member.filename == "resources/default_app.asar":
                    continue

                name = "IntelliPlan.exe" if member.filename == "electron.exe" else member.filename
                with rf.open(member) as src, zf.open(name, "w") as dest:
                    copyfileobj(src, dest)

        for file in sorted((desktop / "src").rglob("*")):
            if file.is_file() and file.suffix in {".js", ".html", ".css", ".ps1"}:
                zf.write(file, "resources/app/" + file.relative_to(desktop).as_posix())

        pkg = json.loads((desktop / "package.json").read_text(encoding="utf8"))
        metadata = {key: pkg[key] for key in ("version", "main", "license")}
        metadata.update(name="intelliplan-overlay-beta", productName="IntelliPlan Overlay Beta", overlayBeta=True)
        zf.writestr("resources/app/package.json", json.dumps(metadata))
        zf.write(desktop.parent / "static/icons/icon-512.png", "resources/icon.png")
        zf.writestr("README.txt", "Extract all files, then run IntelliPlan.exe and sign in with your beta account.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Repackage Electron app.")
    parser.add_argument("runtime", type=Path, help="Path to the official electron zip")
    parser.add_argument("desktop", type=Path, help="Path to the desktop source folder")
    parser.add_argument("output", type=Path, help="Path for the output zip file")

    args = parser.parse_args()
    build(args.runtime, args.desktop, args.output)
