"""``system.stats``: memory, load and disk, read from inside the container.

``/proc/meminfo`` and the root disk describe the machine Docker runs on, which
on the WSL host is the Linux VM and not Windows. A file that does not exist (no
cgroup v2, no ``/proc``) leaves its fields out.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from app.metrics.log import Readings, Warnings, emit

MB = 1024 * 1024
GB = 1024 * MB

MEMORY_LIMIT_PCT = 90
DISK_LIMIT_PCT = 90
#: Memory has to stay high this many samples in a row; a short peak is normal.
MEMORY_SAMPLES = 3


def _read(path: Path) -> str | None:
    try:
        return path.read_text()
    except FileNotFoundError:
        return None


def _kb_fields(content: str) -> dict[str, int]:
    """``{name: kB}`` from a ``/proc`` file with ``Name:   123 kB`` lines."""
    fields: dict[str, int] = {}
    for line in content.splitlines():
        name, _, value = line.partition(":")
        parts = value.split()
        if len(parts) == 2 and parts[1] == "kB":
            fields[name] = int(parts[0])
    return fields


def cgroup_memory(current: str | None, stat: str | None) -> int | None:
    """Bytes a container uses, from cgroup v2's ``memory.current`` and ``memory.stat``.

    File cache the kernel can drop at any time (``inactive_file``) is left out.
    """
    if current is None or stat is None:
        return None
    inactive = next((int(line.split()[1]) for line in stat.splitlines() if line.startswith("inactive_file ")), 0)
    return max(int(current) - inactive, 0)


class SystemSampler:
    def __init__(self, process: str, readings: Readings, warnings: Warnings, root: Path = Path("/")) -> None:
        self._process = process
        self._readings = readings
        self._warnings = warnings
        self._root = root

    def _process_memory(self) -> dict[str, Any]:
        content = _read(self._root / "proc/self/status")
        return {} if content is None else {"process_mb": round(_kb_fields(content)["VmRSS"] / 1024, 1)}

    def _container_memory(self) -> dict[str, Any]:
        cgroup = self._root / "sys/fs/cgroup"
        used = cgroup_memory(_read(cgroup / "memory.current"), _read(cgroup / "memory.stat"))
        if used is None:
            return {}
        fields = {"container_mb": round(used / MB, 1)}
        limit = (_read(cgroup / "memory.max") or "max").strip()
        if limit != "max":
            fields["container_limit_mb"] = round(int(limit) / MB, 1)
            self._warnings.check(
                "container_memory", used / int(limit) * 100, MEMORY_LIMIT_PCT, samples=MEMORY_SAMPLES
            )
        return fields

    def _host_memory(self) -> dict[str, Any]:
        content = _read(self._root / "proc/meminfo")
        if content is None:
            return {}
        meminfo = _kb_fields(content)
        total = meminfo["MemTotal"]
        used = total - meminfo["MemAvailable"]
        self._warnings.check("host_memory", used / total * 100, MEMORY_LIMIT_PCT, samples=MEMORY_SAMPLES)
        return {"host_total_mb": round(total / 1024, 1), "host_used_mb": round(used / 1024, 1)}

    def _load(self) -> dict[str, Any]:
        return {"load_1m": round(os.getloadavg()[0], 2), "cpus": os.cpu_count()}

    def _disk(self) -> dict[str, Any]:
        disk = os.statvfs(self._root)
        total = disk.f_blocks * disk.f_frsize
        free = disk.f_bavail * disk.f_frsize
        self._warnings.check("disk", 100 - free / total * 100, DISK_LIMIT_PCT)
        return {"disk_total_gb": round(total / GB, 1), "disk_free_gb": round(free / GB, 1)}

    def sample(self) -> None:
        """Log one ``system.stats`` line."""
        fields: dict[str, Any] = {"process": self._process}
        for name, reading in (
            ("process_memory", self._process_memory),
            ("container_memory", self._container_memory),
            ("host_memory", self._host_memory),
            ("load", self._load),
            ("disk", self._disk),
        ):
            fields |= self._readings.read(name, reading)
        emit("system.stats", fields)
