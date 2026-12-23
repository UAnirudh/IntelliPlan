import argparse
import json
import subprocess
import tempfile
import shutil
from pathlib import Path
from shutil import copyfileobj
from zipfile import ZipFile

def build(runtime: Path, desktop: Path, output: Path):
    desktop = desktop.resolve()
    output.parent.mkdir(parents=True, exist_ok=True)

    # Create a temporary directory for the payload
    with tempfile.TemporaryDirectory(prefix="nsi_build_") as tmp_dir:
        root = Path(tmp_dir)
        payload_path = root / "payload"

        # 1. Extract and Repackage Electron files into payload
        with ZipFile(runtime, 'r') as rf:
            for member in rf.infolist():
                if member.is_dir() or member.filename == "resources/default_app.asar":
                    continue

                name = "IntelliPlan.exe" if member.filename == "electron.exe" else member.filename
                target_path = payload_path / name
                target_path.parent.mkdir(parents=True, exist_ok=True)

                with rf.open(member) as src, open(target_path, "wb") as dest:
                    copyfileobj(src, dest)

        # 2. Copy Desktop source files
        for file in sorted((desktop / "src").rglob("*")):
            if file.is_file() and file.suffix in {".js", ".html", ".css", ".ps1"}:
                dest_path = payload_path / "resources" / "app" / file.relative_to(desktop)
                dest_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(file, dest_path)

        # 3. Handle Metadata
        pkg = json.loads((desktop / "package.json").read_text(encoding="utf8"))
        metadata = {key: pkg[key] for key in ("version", "main", "license")}
        metadata.update(name="intelliplan-overlay-beta", productName="IntelliPlan Overlay Beta", overlayBeta=True)

        meta_file = payload_path / "resources" / "app" / "package.json"
        meta_file.parent.mkdir(parents=True, exist_ok=True)
        meta_file.write_text(json.dumps(metadata))

        icon_path = desktop.parent / "static" / "icons" / "icon-512.png"
        shutil.copy2(icon_path, payload_path / "resources" / "icon.png")
        shutil.copy2(icon_path.with_name("favicon.ico"), payload_path / "resources")
        for name in ("IntelliPlan.exe", "resources/app/src/main.js",
                     "resources/app/src/overlay-login.js", "resources/app/src/study-assistant-bar.html"):
            if not (payload_path / name).stat().st_size:
                raise ValueError(f"Empty payload file {name}")

        # Remove only files we ship. Leave any user-created files in place.
        cleanup_lines = []
        for item in sorted(payload_path.rglob("*"), reverse=True):
            rel_path = item.relative_to(payload_path).as_posix().replace("/", "\\")
            if any(c in rel_path for c in '$"*?\r\n'):
                raise ValueError("Invalid path for installer")
            command = "RMDir" if item.is_dir() else "Delete"
            cleanup_lines.append(f'{command} "$INSTDIR\\{rel_path}"')
        (root / "cleanup.nsh").write_text("\n".join(cleanup_lines), encoding="utf8")
        shutil.copy2(Path(__file__).with_name("overlay.nsi"), root)
        subprocess.run(["makensis", "overlay.nsi"], cwd=root, check=True)
        shutil.copyfile(root / "PlaniBeta.exe", output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Build Electron Installer.")
    parser.add_argument("runtime", type=Path, help="Path to the official electron zip")
    parser.add_argument("desktop", type=Path, help="Path to the desktop source folder")
    parser.add_argument("output", type=Path, help="Path for the output exe")

    args = parser.parse_args()
    build(args.runtime, args.desktop, args.output)
