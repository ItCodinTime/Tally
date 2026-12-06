#!/usr/bin/env python3
"""Create or verify a checksummed backup of the file-backed Tally store.

For a transactionally consistent production backup, pause inspection/report writes
or snapshot the underlying volume before running this command.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import tarfile
from datetime import UTC, datetime
from pathlib import Path


def _hash_stream(handle) -> str:
    digest = hashlib.sha256()
    for chunk in iter(lambda: handle.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def sha256(path: Path) -> str:
    with path.open("rb") as handle:
        return _hash_stream(handle)


def manifest(root: Path) -> dict:
    files = []
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        rel = path.relative_to(root).as_posix()
        files.append({"path": rel, "size": path.stat().st_size, "sha256": sha256(path)})
    return {
        "schema": "tally.backup.v1",
        "created_at": datetime.now(UTC).isoformat().replace("+00:00", "Z"),
        "files": files,
    }


def create(source: Path, destination: Path, retention: int) -> Path:
    source = source.resolve()
    destination = destination.resolve()
    if not source.is_dir():
        raise SystemExit(f"Source does not exist: {source}")
    if destination == source or source in destination.parents:
        raise SystemExit("Backup destination must be outside the estates data directory")
    destination.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    final = destination / f"tally-estates-{stamp}.tar.gz"
    # Stream files straight into the archive (no full temp copy, which would
    # need as much free disk as the store itself).  If a file changes between
    # hashing and archiving, verify() fails loudly rather than passing silently.
    data = manifest(source)
    partial = destination / f".{final.name}.partial"
    try:
        with tarfile.open(partial, "w:gz") as archive:
            for item in data["files"]:
                archive.add(source / item["path"], arcname=f"estates/{item['path']}", recursive=False)
            body = json.dumps(data, indent=2).encode("utf-8")
            info = tarfile.TarInfo("estates/BACKUP-MANIFEST.json")
            info.size = len(body)
            info.mtime = int(datetime.now(UTC).timestamp())
            archive.addfile(info, io.BytesIO(body))
        os.replace(partial, final)
    finally:
        partial.unlink(missing_ok=True)
    checksum = sha256(final)
    final.with_suffix(final.suffix + ".sha256").write_text(f"{checksum}  {final.name}\n", encoding="ascii")
    backups = sorted(destination.glob("tally-estates-*.tar.gz"), reverse=True)
    for old in backups[max(1, retention):]:
        old.unlink()
        old.with_suffix(old.suffix + ".sha256").unlink(missing_ok=True)
    return final


def verify(archive_path: Path) -> None:
    archive_path = archive_path.resolve()
    checksum_path = archive_path.with_suffix(archive_path.suffix + ".sha256")
    expected = checksum_path.read_text(encoding="ascii").split()[0]
    actual = sha256(archive_path)
    if actual != expected:
        raise SystemExit("Archive checksum mismatch")
    # Hash members while streaming; nothing is extracted to disk.
    hashes: dict[str, str] = {}
    recorded = None
    with tarfile.open(archive_path, "r:gz") as archive:
        for member in archive:
            name = member.name
            if member.issym() or member.islnk() or name.startswith("/") or ".." in Path(name).parts:
                raise SystemExit(f"Unsafe archive member: {name}")
            if not member.isfile() or not name.startswith("estates/"):
                continue
            handle = archive.extractfile(member)
            rel = name[len("estates/"):]
            if rel == "BACKUP-MANIFEST.json":
                recorded = json.loads(handle.read().decode("utf-8"))
            else:
                hashes[rel] = _hash_stream(handle)
    if recorded is None:
        raise SystemExit("Backup manifest missing from archive")
    for item in recorded.get("files") or []:
        if hashes.get(item["path"]) != item["sha256"]:
            raise SystemExit(f"Backup content verification failed: {item['path']}")
    print(f"verified {archive_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    make = sub.add_parser("create")
    make.add_argument("--source", type=Path, required=True)
    make.add_argument("--destination", type=Path, required=True)
    make.add_argument("--retention", type=int, default=14)
    check = sub.add_parser("verify")
    check.add_argument("archive", type=Path)
    args = parser.parse_args()
    if args.command == "create":
        output = create(args.source, args.destination, max(1, args.retention))
        print(output)
        verify(output)
    else:
        verify(args.archive)


if __name__ == "__main__":
    main()
