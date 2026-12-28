using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Windows.Forms;

namespace AiliNative
{
    /// <summary>Original Aila launch screen: a quiet light canvas with the geometric A mark, drawn locally before WebView2 exists.</summary>
    internal sealed class BrandSplash : Control
    {
        private readonly Timer _ticker = new Timer();
        private readonly Stopwatch _clock = new Stopwatch();
        private string _status = "正在启动…";
        private bool _failed;
        private bool _tickerDisposed;
        private Bitmap _staticFrame;
        private Size _staticSize;
        private string _staticStatus;

        private static readonly Color Canvas = Color.FromArgb(241, 241, 244);
        private static readonly Color Ink = Color.FromArgb(25, 25, 31);
        private static readonly Color Muted = Color.FromArgb(113, 113, 128);
        private static readonly Color Cobalt = Color.FromArgb(49, 84, 225);
        private static readonly Color CobaltSoft = Color.FromArgb(126, 147, 232);
        private static readonly Color Track = Color.FromArgb(219, 219, 226);
        private static readonly Color Danger = Color.FromArgb(176, 35, 42);

        public BrandSplash()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint | ControlStyles.ResizeRedraw, true);
            BackColor = Canvas;
            _ticker.Interval = 33;
            _ticker.Tick += OnTick;
        }

        private void OnTick(object sender, EventArgs e) { Invalidate(); }

        public string Status
        {
            get { return _status; }
            set { _status = value ?? ""; if (IsHandleCreated) Invalidate(); }
        }

        public void ShowError(string text)
        {
            _status = text ?? "";
            _failed = true;
            _ticker.Stop();
            if (IsHandleCreated) Invalidate();
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            _clock.Restart();
            if (!_failed) _ticker.Start();
        }

        protected override void OnHandleDestroyed(EventArgs e)
        {
            if (!_tickerDisposed) _ticker.Stop();
            base.OnHandleDestroyed(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !_tickerDisposed)
            {
                _tickerDisposed = true;
                if (_staticFrame != null) { _staticFrame.Dispose(); _staticFrame = null; }
                _ticker.Tick -= OnTick;
                _ticker.Stop();
                _ticker.Dispose();
            }
            base.Dispose(disposing);
        }

        private static float Clamp01(float value) { return value < 0f ? 0f : value > 1f ? 1f : value; }
        private static float Range(float value, float start, float end) { return Clamp01((value - start) / (end - start)); }
        private static float EaseOut(float value) { float x = 1f - Clamp01(value); return 1f - x * x * x; }
        private static float EaseInOut(float value) { float x = Clamp01(value); return x < .5f ? 4f * x * x * x : 1f - (float)Math.Pow(-2f * x + 2f, 3) / 2f; }

        private static GraphicsPath Rounded(RectangleF rect, float radius)
        {
            float d = Math.Min(Math.Min(rect.Width, rect.Height), radius * 2f);
            if (d < .01f) d = .01f;
            GraphicsPath path = new GraphicsPath();
            path.AddArc(rect.X, rect.Y, d, d, 180f, 90f);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270f, 90f);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0f, 90f);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90f, 90f);
            path.CloseFigure();
            return path;
        }

        private static Pen RoundPen(Color color, float width)
        {
            Pen pen = new Pen(color, width);
            pen.StartCap = LineCap.Round; pen.EndCap = LineCap.Round; pen.LineJoin = LineJoin.Round;
            return pen;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            int width = ClientSize.Width, height = ClientSize.Height;
            if (width < 2 || height < 2) return;
            float t = _clock.ElapsedMilliseconds / 1000f;
            // Intro lasts a third of a second. After that cache the expensive static
            // vector/text layer and repaint only the small moving packet at 30 Hz.
            if (_failed || t < .36f) { RenderFrame(e.Graphics, width, height, t, true); return; }
            if (_staticFrame == null || _staticSize.Width != width || _staticSize.Height != height || _staticStatus != _status)
            {
                if (_staticFrame != null) _staticFrame.Dispose();
                _staticFrame = new Bitmap(width, height, PixelFormat.Format32bppPArgb);
                _staticSize = new Size(width, height);
                _staticStatus = _status;
                using (Graphics cacheGraphics = Graphics.FromImage(_staticFrame)) RenderFrame(cacheGraphics, width, height, 1f, false);
            }
            e.Graphics.DrawImageUnscaled(_staticFrame, 0, 0);
            RenderPacket(e.Graphics, width, height, t);
        }

        private void RenderFrame(Graphics g, int width, int height, float t, bool drawPacket)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;
            g.Clear(Canvas);

            float s = Math.Max(.72f, Math.Min(1.85f, Math.Min(width / 1280f, height / 820f)));
            float cx = width / 2f, cy = height * .418f;
            float markIn = EaseOut(Range(t, 0f, .18f));
            float textIn = EaseOut(Range(t, .08f, .28f));
            float progressIn = EaseOut(Range(t, .14f, .34f));
            int markAlpha = (int)(255f * markIn);
            int textAlpha = (int)(255f * textIn);

            GraphicsState canvas = g.Save();
            g.TranslateTransform(cx, cy);
            float k = s * 1.17f * (.985f + .015f * markIn);
            g.ScaleTransform(k, k);
            g.TranslateTransform(-64f, -64f);
            using (Pen leg = RoundPen(Color.FromArgb(markAlpha, Cobalt), 11.5f))
            {
                g.DrawLine(leg, 64f, 28f, 34f, 95f);
                g.DrawLine(leg, 64f, 28f, 94f, 95f);
            }
            using (SolidBrush core = new SolidBrush(Color.FromArgb(markAlpha, CobaltSoft))) g.FillEllipse(core, 64f - 4.4f, 53f - 4.4f, 8.8f, 8.8f);
            using (GraphicsPath bar = Rounded(new RectangleF(37f, 66f, 54f, 15f), 7.5f))
            using (SolidBrush talk = new SolidBrush(Color.FromArgb(markAlpha, Cobalt))) g.FillPath(talk, bar);
            using (SolidBrush dot = new SolidBrush(Color.FromArgb(markAlpha, Color.White))) g.FillEllipse(dot, 64f - 2.5f, 73.5f - 2.5f, 5f, 5f);
            g.Restore(canvas);

            if (textAlpha > 0)
            {
                using (Font bold = new Font("Segoe UI Semibold", 22f * s, FontStyle.Regular, GraphicsUnit.Pixel))
                using (Font light = new Font("Segoe UI", 22f * s, FontStyle.Regular, GraphicsUnit.Pixel))
                using (StringFormat sf = (StringFormat)StringFormat.GenericTypographic.Clone())
                using (SolidBrush ink = new SolidBrush(Color.FromArgb(textAlpha, Ink)))
                {
                    sf.FormatFlags |= StringFormatFlags.NoWrap;
                    float y = cy + 100f * s;
                    SizeF a = g.MeasureString("Aila", bold, 1000, sf), b = g.MeasureString(" Studio", light, 1000, sf);
                    float x = cx - (a.Width + b.Width) / 2f;
                    g.DrawString("Aila", bold, ink, x, y, sf);
                    g.DrawString(" Studio", light, ink, x + a.Width, y, sf);
                }
            }

            if (textAlpha > 0)
            {
                using (Font statusFont = new Font("Microsoft YaHei UI", (_failed ? 12.5f : 12f) * s, FontStyle.Regular, GraphicsUnit.Pixel))
                using (SolidBrush color = new SolidBrush(Color.FromArgb(_failed ? textAlpha : (int)(textAlpha * .82f), _failed ? Danger : Muted)))
                using (StringFormat center = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Near, Trimming = StringTrimming.None })
                {
                    RectangleF rect = new RectangleF(54f, cy + 142f * s, Math.Max(40f, width - 108f), Math.Max(72f, height - (cy + 142f * s) - 20f));
                    g.DrawString(_status, statusFont, color, rect, center);
                }
            }

            if (drawPacket && !_failed && progressIn > .001f)
            {
                float tw = 184f * s, th = 3f * s, tx = cx - tw / 2f, ty = cy + 176f * s;
                using (GraphicsPath track = Rounded(new RectangleF(tx, ty, tw, th), th / 2f))
                using (SolidBrush tb = new SolidBrush(Color.FromArgb((int)(255f * progressIn), Track))) g.FillPath(tb, track);
            }
        }

        private void RenderPacket(Graphics g, int width, int height, float t)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            float s = Math.Max(.72f, Math.Min(1.85f, Math.Min(width / 1280f, height / 820f)));
            float cx = width / 2f, cy = height * .418f;
            float tw = 184f * s, th = 3f * s, tx = cx - tw / 2f, ty = cy + 176f * s;
            float pw = 64f * s;
            float phase = (t % 1.8f) / 1.8f;
            float px = tx - pw + EaseInOut(phase) * (tw + pw);
            GraphicsState rail = g.Save();
            using (GraphicsPath clip = Rounded(new RectangleF(tx, ty, tw, th), th / 2f)) g.SetClip(clip, CombineMode.Intersect);
            using (GraphicsPath packet = Rounded(new RectangleF(px, ty, pw, th), th / 2f))
            using (SolidBrush pb = new SolidBrush(Color.FromArgb(235, Cobalt))) g.FillPath(pb, packet);
            g.Restore(rail);
        }
    }
}
