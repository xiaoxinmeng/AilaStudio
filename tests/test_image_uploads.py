"""Private upload store and opt-in multimodal request expansion."""
from __future__ import annotations
import base64, sys, tempfile, unittest
from pathlib import Path
from unittest import mock
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import image_uploads as images
import server
PNG = b"\x89PNG\r\n\x1a\n" + b"test-raster-bytes"
JPEG = b"\xff\xd8\xff\xe0" + b"jpeg-test"
WEBP = b"RIFF\x10\x00\x00\x00WEBPVP8 " + b"test"
class ImageUploadTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = images.ImageUploadStore(Path(self.tmp.name) / "images")
    def tearDown(self): self.tmp.cleanup()
    def save(self, data=PNG, mime="image/png", name="shot.png"):
        return self.store.save(name, mime, base64.b64encode(data).decode())
    def test_upload_stores_private_copy_and_returns_real_path_without_trusting_name(self):
        item = self.save(name="..\\..\\secret\\我的图片.png")
        self.assertRegex(item["id"], r"^[0-9a-f]{32}$")
        self.assertEqual(item["name"], "我的图片.png")
        self.assertEqual(Path(item["path"]).parent, self.store.directory.resolve())
        self.assertEqual(Path(item["path"]).name, item["id"] + ".png")
        self.assertEqual(Path(item["path"]).read_bytes(), PNG)
        self.assertEqual(item["size"], len(PNG))
        self.assertEqual(self.store.read(item["id"]), (PNG, "image/png"))
    def test_png_jpeg_webp_accepted_and_magic_must_match_declaration(self):
        self.assertTrue(self.save(JPEG, "image/jpeg").get("ok") is None)
        self.assertTrue(self.save(WEBP, "image/webp"))
        for data, mime in [(b"not an image", "image/png"), (PNG, "image/jpeg"), (JPEG, "image/gif"), (PNG, "")]:
            with self.subTest(data=data[:8], mime=mime), self.assertRaises(images.ImageUploadError): self.save(data, mime)
    def test_invalid_encoding_oversize_empty_and_unknown_ids_rejected(self):
        for mime, data in [("image/png", "not-base64"), ("image/png", ""), ("image/png", "A" * 1500000)]:
            with self.subTest(mime=mime, size=len(data)), self.assertRaises(images.ImageUploadError): self.store.save("x", mime, data)
        for bad in ["../x.png", "A" * 32, "", None]:
            with self.subTest(bad=bad), self.assertRaises(images.ImageUploadError): self.store.read(bad)
    def test_private_reference_becomes_standard_inline_image_only_when_present(self):
        item = self.save()
        original = [{"role":"user", "content":[{"type":"aila_image", "upload_id":item["id"]}, {"type":"text", "text":"describe"}]}]
        wire = images.resolve_chat_messages(original, self.store)
        self.assertEqual(original[0]["content"][0]["type"], "aila_image")
        self.assertEqual(wire[0]["content"][0]["type"], "image_url")
        self.assertEqual(wire[0]["content"][0]["image_url"]["url"], "data:image/png;base64," + base64.b64encode(PNG).decode())
        server.Handler.validate_chat_body({"messages":wire, "model":"qwen"})
    def test_vision_off_text_never_reads_upload(self):
        plain = [{"role":"user", "content":"[图片附件: shot.png]\n图片路径: /private/shot.png\n视觉输入未开启：仅提供路径，未发送或显示图片内容。"}]
        with mock.patch.object(self.store, "read") as read:
            wire = images.resolve_chat_messages(plain, self.store)
        read.assert_not_called()
        self.assertEqual(wire, plain)
        self.assertNotIn("image_url", str(wire))
        self.assertNotIn("base64", str(wire))
    def test_deleted_or_forged_reference_is_request_error(self):
        for ident in ["0"*32, "../outside", 17]:
            with self.subTest(ident=ident), self.assertRaises(images.ImageUploadError):
                images.resolve_chat_messages([{"role":"user","content":[{"type":"aila_image","upload_id":ident}]}], self.store)
    def test_old_images_are_dropped_to_text_so_long_history_has_bounded_body(self):
        a, b = self.save(), self.save()
        messages = [{"role":"user","content":[{"type":"aila_image","upload_id":a["id"]}]}, {"role":"assistant","content":"ok"}, {"role":"user","content":[{"type":"aila_image","upload_id":b["id"]}, {"type":"text","text":"new"}]}]
        with mock.patch.object(images, "MAX_INLINE_RAW_BYTES", len(PNG) + 2):
            wire = images.resolve_chat_messages(messages, self.store)
        self.assertEqual(wire[0]["content"][0]["type"], "text")
        self.assertIn("较早", wire[0]["content"][0]["text"])
        self.assertEqual(wire[2]["content"][0]["type"], "image_url")
        self.assertEqual(wire[1], {"role":"assistant", "content":"ok"})
    def test_standard_external_image_url_is_not_rewritten(self):
        part = {"type":"image_url", "image_url":{"url":"https://example.test/a.png"}}
        wire = images.resolve_chat_messages([{"role":"user", "content":[part]}], self.store)
        self.assertEqual(wire[0]["content"][0], part)
class _Event:
    def __init__(self): self.flag = False
    def is_set(self): return self.flag
class _Cancels:
    def register(self, rid): return _Event()
    def bind_session(self, *args): pass
    def forget_session(self, *args): pass
    def unregister(self, *args): pass
class _App:
    managed = False
    unsupported_chat_fields = {}
    def __init__(self, store): self.cancels = _Cancels(); self.image_uploads = store; self.log_lock = __import__("threading").Lock(); self.store = type("Store", (), {"get_settings": lambda s: {"separate_reasoning_content": False}})()
    def log(self, message): pass
    def chat_capability_key(self, model): return model
class ProxyIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = images.ImageUploadStore(Path(self.tmp.name) / "images")
    def tearDown(self): self.tmp.cleanup()
    def proxy(self):
        store = self.store
        class Handler(server.Handler):
            def __init__(self): self._fake_app = _App(store); self.seen = None; self.sent = None
            @property
            def app(self): return self._fake_app
            @property
            def server(self): return type("S", (), {"app": self._fake_app})()
            def request_upstream(self, payload, event, request_id): self.seen = payload; return {"choices":[{"message":{"content":"ok"}}]}
            def _send_json(self, status, payload): self.sent = (status, payload)
        return Handler()
    def test_real_handle_chat_forwards_private_reference_as_openai_image_url(self):
        item = self.store.save("shot.png", "image/png", base64.b64encode(PNG).decode())
        h = self.proxy()
        h.handle_chat("qwen", {"model":"qwen", "stream":False, "messages":[{"role":"user", "content":[{"type":"aila_image", "upload_id":item["id"]}, {"type":"text", "text":"what color"}]}]})
        self.assertEqual(h.sent[0], 200)
        user = h.seen["messages"][-1]
        self.assertEqual(user["content"][0]["type"], "image_url")
        self.assertTrue(user["content"][0]["image_url"]["url"].startswith("data:image/png;base64,"))
        self.assertEqual(user["content"][1], {"type":"text", "text":"what color"})
    def test_real_handle_chat_off_mode_keeps_plain_text_without_reading_pixels(self):
        h = self.proxy()
        text = "[图片附件: shot.png]\n图片路径: C:\\uploads\\shot.jpg\n视觉输入未开启：仅提供路径，未发送或显示图片内容。"
        h.handle_chat("qwen", {"model":"qwen", "stream":False, "messages":[{"role":"user", "content":text}]})
        self.assertEqual(h.sent[0], 200)
        self.assertEqual(h.seen["messages"][-1]["content"], text)
        self.assertNotIn("image_url", str(h.seen))
if __name__ == "__main__": unittest.main()
