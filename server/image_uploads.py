"""Private raster uploads used by the chat composer's vision control.

Only decoded, client-compressed PNG/JPEG/WebP files are stored. The stored
filename is server-generated; a display name never becomes a path. Vision-off
requests never read these files. Vision-on requests use a private reference
which is resolved here to standard OpenAI image_url content parts.
"""
from __future__ import annotations

import base64
import binascii
import copy
import os
import re
import tempfile
import threading
import uuid
from pathlib import Path

MAX_IMAGE_BYTES = 1024 * 1024
MAX_INLINE_RAW_BYTES = 3 * 1024 * 1024
MAX_REQUEST_IMAGES = 8
UPLOAD_ID = re.compile(r"^[0-9a-f]{32}$")
_KINDS = {"image/png": ("png", lambda b: b.startswith(b"\x89PNG\r\n\x1a\n")), "image/jpeg": ("jpg", lambda b: b.startswith(b"\xff\xd8\xff")), "image/webp": ("webp", lambda b: len(b) >= 12 and b[:4] == b"RIFF" and b[8:12] == b"WEBP")}


class ImageUploadError(ValueError):
    pass


class ImageUploadStore:
    def __init__(self, directory):
        self.directory = Path(directory)
        self._lock = threading.RLock()

    @staticmethod
    def _display_name(raw):
        name = str(raw or "image").replace("\\", "/").split("/")[-1]
        name = "".join(ch for ch in name if ch.isprintable() and ch not in "<>\r\n\t")[:180].strip()
        return name or "image"

    def save(self, name, mime, encoded):
        kind = str(mime or "").strip().lower()
        if kind not in _KINDS:
            raise ImageUploadError("image must be PNG, JPEG or WebP")
        if not isinstance(encoded, str) or not encoded:
            raise ImageUploadError("image data is required")
        # Reject before decoding when the declared base64 is clearly oversized.
        if len(encoded) > ((MAX_IMAGE_BYTES + 2) // 3) * 4 + 16:
            raise ImageUploadError("image exceeds the 1 MB upload limit")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError):
            raise ImageUploadError("image data is not valid base64")
        if not data or len(data) > MAX_IMAGE_BYTES:
            raise ImageUploadError("image exceeds the 1 MB upload limit")
        ext, check = _KINDS[kind]
        if not check(data):
            raise ImageUploadError("image bytes do not match the declared type")
        image_id = uuid.uuid4().hex
        with self._lock:
            self.directory.mkdir(parents=True, exist_ok=True)
            target = self.directory / (image_id + "." + ext)
            fd, temp = tempfile.mkstemp(prefix=".upload-", dir=str(self.directory))
            try:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temp, target)
            except Exception:
                try: os.unlink(temp)
                except OSError: pass
                raise
        return {"id": image_id, "name": self._display_name(name), "mime": kind, "size": len(data), "path": str(target.resolve())}

    def read(self, image_id):
        if not isinstance(image_id, str) or not UPLOAD_ID.fullmatch(image_id):
            raise ImageUploadError("invalid uploaded image reference")
        for kind, (ext, check) in _KINDS.items():
            target = self.directory / (image_id + "." + ext)
            try:
                with target.open("rb") as stream:
                    data = stream.read(MAX_IMAGE_BYTES + 1)
            except FileNotFoundError:
                continue
            except OSError as exc:
                raise ImageUploadError("uploaded image is unreadable: " + str(exc))
            if not data or len(data) > MAX_IMAGE_BYTES or not check(data):
                raise ImageUploadError("uploaded image is invalid")
            return data, kind
        raise ImageUploadError("uploaded image was not found")


def resolve_chat_messages(messages, store):
    """Resolve private UI references; leave standard text/image_url parts untouched.

    Only the newest image attachments that fit the inline budget are expanded.
    Older references become a short text note, preventing a long conversation
    from replaying every earlier screenshot on every turn.
    """
    result = copy.deepcopy(messages)
    remaining = MAX_INLINE_RAW_BYTES
    count = 0
    for message in reversed(result):
        content = message.get("content")
        if not isinstance(content, list):
            continue
        rebuilt = []
        for part in content:
            if not isinstance(part, dict) or part.get("type") != "aila_image":
                rebuilt.append(part)
                continue
            image_id = part.get("upload_id")
            data, mime = store.read(image_id)
            if count >= MAX_REQUEST_IMAGES or len(data) > remaining:
                rebuilt.append({"type": "text", "text": "[较早的图片附件未随本次请求重复发送]"})
                continue
            remaining -= len(data)
            count += 1
            rebuilt.append({"type": "image_url", "image_url": {"url": "data:" + mime + ";base64," + base64.b64encode(data).decode("ascii")}})
        message["content"] = rebuilt
    return result
