/* Aila Studio · input-side vision semantics and raster image preparation. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.AilaVision = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
  const MAX_COMPRESSED_BYTES = 560 * 1024; // five images stay inside the native 8 MB request limit
  const IMAGE_NAME = /\.(png|jpe?g|webp|gif|bmp)$/i;
  const RASTER_MIME = /^image\/(png|jpeg|webp|gif|bmp)$/i;
  function isImageFile(file) {
    if (!file) return false;
    const mime = String(file.type || "").toLowerCase();
    if (mime === "image/svg+xml" || mime === "image/svg") return false; // SVG stays a readable text attachment.
    return RASTER_MIME.test(mime) || (!mime && IMAGE_NAME.test(String(file.name || "")));
  }
  function imageAttachments(message) {
    return ((message && message.attachments) || []).filter(function (a) { return a && a.kind === "image"; });
  }
  function messageText(message) {
    let text = String((message && message.content) || "");
    ((message && message.attachments) || []).forEach(function (a) {
      if (!a || a.kind === "image") return;
      text += (text ? "\n\n" : "") + "[附件: " + (a.name || "附件") + "]\n" + (a.text == null ? "" : a.text);
    });
    return text;
  }
  /** Build the actual wire content. Off mode is textual and never references image bytes. */
  function messageContent(message, seeImages) {
    const text = messageText(message);
    const images = imageAttachments(message);
    if (!images.length) return text;
    if (!seeImages) {
      const paths = images.map(function (a) {
        return "[图片附件: " + (a.name || "image") + "]\n图片路径: " + (a.path || "") + "\n视觉输入未开启：仅提供路径，未发送或显示图片内容。";
      });
      return (text ? text + "\n\n" : "") + paths.join("\n\n");
    }
    const usable = images.filter(function (a) { return typeof a.id === "string" && /^[0-9a-f]{32}$/.test(a.id); });
    if (!usable.length) return text;
    const names = usable.map(function (a) { return a.name || "image"; }).join("、");
    const body = (text ? text + "\n\n" : "") + "[随消息附上 " + usable.length + " 张图片：" + names + "]";
    return usable.map(function (a) { return { type: "aila_image", upload_id: a.id }; }).concat([{ type: "text", text: body }]);
  }
  function hasVisibleContent(message) { return !!String((message && message.content) || "").length || !!((message && message.attachments) || []).length; }
  function capabilityState(params, runtimeReported) {
    const wanted = !!(params && params.visionEnabled === true);
    return { wanted: wanted, available: runtimeReported === true, canSeeImages: wanted && runtimeReported === true };
  }
  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onerror = function () { reject(new Error("无法读取处理后的图片")); };
      reader.onload = function () {
        const url = String(reader.result || ""); const comma = url.indexOf(",");
        if (comma < 0) reject(new Error("图片编码失败")); else resolve(url.slice(comma + 1));
      };
      reader.readAsDataURL(blob);
    });
  }
  async function loadRaster(file) {
    if (typeof createImageBitmap === "function") {
      try { return await createImageBitmap(file); } catch (_) { /* fall back to an HTMLImageElement */ }
    }
    return new Promise(function (resolve, reject) {
      const url = URL.createObjectURL(file); const img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("图片解码失败")); };
      img.src = url;
    });
  }
  function canvasBlob(canvas, quality) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", quality); });
  }
  /** Downscale on-device, flatten alpha onto white, then fit a bounded JPEG. */
  async function prepareImage(file) {
    if (!isImageFile(file)) throw new Error("请选择 PNG、JPEG、WebP、GIF 或 BMP 图片");
    if (!file.size) throw new Error("图片文件为空");
    if (file.size > MAX_SOURCE_BYTES) throw new Error("原始图片超过 40 MB，请先缩小图片");
    const source = await loadRaster(file);
    const ow = Number(source.width || source.naturalWidth), oh = Number(source.height || source.naturalHeight);
    if (!(ow > 0 && oh > 0)) { if (source.close) source.close(); throw new Error("图片尺寸无效"); }
    try {
      const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("当前环境无法处理图片");
      for (const maxEdge of [1280, 1024, 896, 768]) {
        const scale = Math.min(1, maxEdge / Math.max(ow, oh));
        const w = Math.max(1, Math.round(ow * scale)), h = Math.max(1, Math.round(oh * scale));
        canvas.width = w; canvas.height = h;
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
        if (scale < 1) { ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high"; }
        ctx.drawImage(source, 0, 0, w, h);
        for (const quality of [0.9, 0.82, 0.74, 0.65]) {
          const blob = await canvasBlob(canvas, quality);
          if (blob && blob.size <= MAX_COMPRESSED_BYTES) return { blob: blob, width: w, height: h, originalWidth: ow, originalHeight: oh, originalBytes: file.size };
        }
      }
      throw new Error("图片压缩后仍超过大小限制");
    } finally { if (source.close) source.close(); }
  }
  async function uploadAttachment(file, opts) {
    const prepared = await prepareImage(file);
    const data = await blobToBase64(prepared.blob);
    const request = (opts && opts.api) || (root.fetch && function (path, init) {
      const headers = Object.assign({ "Content-Type": "application/json", Accept: "application/json" }, (opts && opts.headers) || {});
      return fetch(path, { method: "POST", headers: headers, body: JSON.stringify(init.body) });
    });
    let result;
    if (opts && opts.api) result = await opts.api("/api/uploads/images", { method: "POST", body: { name: file.name || "image", mime: "image/jpeg", data: data }, timeout: 30000 });
    else {
      const res = await request("/api/uploads/images", { body: { name: file.name || "image", mime: "image/jpeg", data: data } });
      let payload = null; try { payload = await res.json(); } catch (_) {}
      if (!res.ok) throw new Error((payload && payload.error && payload.error.message) || "图片上传失败 (HTTP " + res.status + ")");
      result = payload;
    }
    const saved = result && result.image;
    if (!saved || !/^[0-9a-f]{32}$/.test(String(saved.id || "")) || typeof saved.path !== "string" || !saved.path) throw new Error("图片上传响应无效");
    return { kind: "image", id: saved.id, name: file.name || saved.name || "image", path: saved.path, size: prepared.blob.size, originalSize: file.size, type: saved.mime || "image/jpeg", width: prepared.width, height: prepared.height, originalWidth: prepared.originalWidth, originalHeight: prepared.originalHeight, text: "" };
  }
  return { isImageFile: isImageFile, imageAttachments: imageAttachments, messageText: messageText, messageContent: messageContent, hasVisibleContent: hasVisibleContent, capabilityState: capabilityState, prepareImage: prepareImage, uploadAttachment: uploadAttachment, MAX_COMPRESSED_BYTES: MAX_COMPRESSED_BYTES };
});
