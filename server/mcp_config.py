"""Safe local persistence for the Aila Studio mcp.json editor."""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

MAX_BYTES = 2 * 1024 * 1024


def read_config(data_dir):
    path = Path(data_dir).resolve() / "mcp.json"
    if not path.exists():
        return {"ok": True, "path": str(path), "exists": False, "content": ""}
    if not path.is_file():
        raise ValueError("mcp.json 路径不是普通文件")
    if path.stat().st_size > MAX_BYTES:
        raise ValueError("mcp.json 超过 2 MiB 编辑上限")
    return {"ok": True, "path": str(path), "exists": True, "content": path.read_text(encoding="utf-8-sig")}


def write_config(data_dir, content):
    if not isinstance(content, str) or not content.strip():
        raise ValueError("没有可保存的 JSON 内容")
    if len(content.encode("utf-8")) > MAX_BYTES:
        raise ValueError("配置超过 2 MiB 上限")
    try:
        value = json.loads(content)
    except (ValueError, TypeError) as exc:
        raise ValueError("JSON 无效：" + str(exc)) from exc
    if not isinstance(value, dict):
        raise ValueError("mcp.json 顶层必须是 JSON 对象")
    servers = value.get("mcpServers", {})
    if not isinstance(servers, dict):
        raise ValueError("mcpServers 必须是对象")
    for name, entry in servers.items():
        if not isinstance(entry, dict):
            raise ValueError("mcpServers.%s 必须是对象" % name)
        command = entry.get("command")
        if command is not None and (not isinstance(command, str) or not command.strip()):
            raise ValueError("mcpServers.%s.command 必须是非空字符串" % name)
    path = Path(data_dir).resolve() / "mcp.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix=".mcp-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, path)
    except Exception:
        try:
            os.unlink(temp)
        except OSError:
            pass
        raise
    return {"ok": True, "path": str(path), "bytes": len(content.encode("utf-8"))}
