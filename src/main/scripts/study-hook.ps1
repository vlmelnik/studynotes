# Study session gestures, all over Windows (low-level mouse hook):
#   Ctrl + drag with the left button  -> a region screenshot (the drag is not
#                                        passed on to the app below)
#   Alt + click on a window           -> that window (its rectangle on screen)
#   right click on a picture          -> that picture (UI Automation; no menu)
#   drag to select / double-click     -> StudyNotes presses Ctrl+C for you, so
#                                        the selection is collected (not in
#                                        terminals, where Ctrl+C stops a program)
# Lines on stdout:  ready | snip-start x y | snip-move x y | snip-end x y |
#                   window x y w h | image x y w h | copied | clip sequence
#                   (physical screen pixels;
#                   clip: the clipboard changed)
# Lines on stdin:   on | off  (a paused session keeps the hook, but it does nothing)
# With STUDY_HOOK_CHECK set it only compiles and exits.
$ErrorActionPreference = 'Stop'
$code = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;
using System.Windows.Automation;
using Point = System.Windows.Point;
using Rect = System.Windows.Rect;

internal static class PictureHit {
  internal static T Find<T>(T hit, Point point, Func<T, ControlType> type, Func<T, Rect> bounds,
      Func<T, T> parent, Func<T, T> child, Func<T, T> sibling) where T : class {
    int remaining = 32;
    T node = hit;
    for (int level = 0; level < 4 && node != null; level++, node = parent(node)) {
      var control = type(node);
      if (control == ControlType.Image && ContainsImage(bounds(node), point)) return node;
      if (level == 0 || control == ControlType.Hyperlink) {
        var image = Descend(node, point, 3, ref remaining, type, bounds, child, sibling);
        if (image != null) return image;
      }
    }
    return null;
  }

  static T Descend<T>(T node, Point point, int depth, ref int remaining, Func<T, ControlType> type,
      Func<T, Rect> bounds, Func<T, T> child, Func<T, T> sibling) where T : class {
    if (depth == 0 || remaining == 0) return null;
    T next = child(node);
    while (next != null && remaining > 0) {
      remaining--;
      var r = bounds(next);
      if (r.IsEmpty || r.Contains(point)) {
        if (type(next) == ControlType.Image && ContainsImage(r, point)) return next;
        var image = Descend(next, point, depth - 1, ref remaining, type, bounds, child, sibling);
        if (image != null) return image;
      }
      if (remaining > 0) next = sibling(next);
    }
    return null;
  }

  static bool ContainsImage(Rect r, Point point) {
    return r.Contains(point) && r.Width >= 16 && r.Height >= 16 &&
        !double.IsInfinity(r.Width) && !double.IsInfinity(r.Height);
  }
}

internal sealed class RightClickDecision {
  bool released, decided, picture;
  internal bool Finished { get { return released && decided; } }
  internal bool Release() { released = true; return decided && !picture; }
  internal bool Decide(bool found) { decided = true; picture = found; return released && !picture; }
}

// tells StudyNotes when the clipboard changed (no polling of big pictures)
public class ClipWatch : NativeWindow {
  [DllImport("user32.dll")] static extern bool AddClipboardFormatListener(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  public ClipWatch() { var cp = new CreateParams(); cp.Parent = new IntPtr(-3); CreateHandle(cp); AddClipboardFormatListener(Handle); }
  protected override void WndProc(ref Message m) { if (m.Msg == 0x031D && StudyHook.active) StudyHook.Say("clip " + GetClipboardSequenceNumber()); base.WndProc(ref m); }
}

public static class StudyHook {
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct MSLL { public POINT pt; public uint mouseData, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public KEYBDINPUT ki; public uint pad1, pad2; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);

  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, IntPtr extra);

  const int WM_LBUTTONDOWN = 0x201, WM_LBUTTONUP = 0x202, WM_MOUSEMOVE = 0x200, WM_RBUTTONDOWN = 0x204, WM_RBUTTONUP = 0x205;
  static HookProc keep;
  static readonly object rightLock = new object();
  static RightClickDecision rightClick;
  static int pictureBusy, warmBusy;
  static IntPtr lastForeground;

  static string ProcessName(IntPtr window) {
    uint pid;
    GetWindowThreadProcessId(window, out pid);
    if (pid == 0) return "";
    using (var process = Process.GetProcessById((int)pid)) return process.ProcessName.ToLowerInvariant();
  }

  static bool Chromium(string name) { return name == "chrome" || name == "msedge" || name == "chromium"; }

  // Query off the hook thread. Chromium may publish the page tree only after an accessibility client connects.
  static void WarmForeground() {
    if (!active) { lastForeground = IntPtr.Zero; return; }
    var window = GetForegroundWindow();
    if (window == IntPtr.Zero || window == lastForeground ||
        System.Threading.Interlocked.Exchange(ref warmBusy, 1) != 0) return;
    lastForeground = window;
    System.Threading.ThreadPool.QueueUserWorkItem(_ => {
      try {
        var name = ProcessName(window);
        if (!Chromium(name) || window != GetForegroundWindow()) return;
        var root = AutomationElement.FromHandle(window);
        var focused = AutomationElement.FocusedElement;
        Say("uia warm " + name + " " + (root != null && focused != null ? "ok" : "empty"));
      } catch (Exception e) { Say("uia warm error " + e.GetType().Name); }
      finally { System.Threading.Interlocked.Exchange(ref warmBusy, 0); }
    });
  }

  static string PictureAt(POINT p, IntPtr window) {
    try {
      string n = ProcessName(window);
      if (n == "studynotes" || n == "electron") return null;
      var pt = new Point(p.x, p.y);
      var walker = TreeWalker.RawViewWalker;
      int attempts = Chromium(n) ? 2 : 1;
      for (int attempt = 1; attempt <= attempts; attempt++) {
        if (attempt > 1) System.Threading.Thread.Sleep(150);
        var hit = AutomationElement.FromPoint(pt);
        Say("uia hit " + n + " " + attempt + " " + (hit == null ? "none" : hit.Current.ControlType.ProgrammaticName));
        var image = PictureHit.Find(hit, pt, e => e.Current.ControlType, e => e.Current.BoundingRectangle,
            walker.GetParent, walker.GetFirstChild, walker.GetNextSibling);
        if (image != null) {
          var r = image.Current.BoundingRectangle;
          return "image " + (int)r.X + " " + (int)r.Y + " " + (int)r.Width + " " + (int)r.Height;
        }
      }
    } catch (Exception e) { Say("uia hit error " + e.GetType().Name); }
    return null;
  }

  static void ReplayRight() {
    Say("right replay down+up");
    mouse_event(0x0008, 0, 0, 0, IntPtr.Zero);
    mouse_event(0x0010, 0, 0, 0, IntPtr.Zero);
  }

  // Only replay once both the classification and the physical release are known.
  static void Right(POINT p, IntPtr window, RightClickDecision click) {
    string pic = null;
    string decision = "uia busy";
    if (System.Threading.Interlocked.Exchange(ref pictureBusy, 1) == 0) {
      var t = new System.Threading.Thread(() => {
        try { pic = PictureAt(p, window); }
        finally { System.Threading.Interlocked.Exchange(ref pictureBusy, 0); }
      });
      t.IsBackground = true; t.Start();
      if (!t.Join(1200)) { decision = "uia timeout"; }
      else { decision = pic == null ? "no image" : "image"; }
    }
    bool picture = decision == "image" && active;
    Say("right decision " + decision + (active ? "" : " paused"));
    bool replay;
    lock (rightLock) {
      replay = click.Decide(picture);
      if (click.Finished) rightClick = null;
    }
    if (picture) Say(pic);
    if (replay) ReplayRight();
  }
  static bool snipping;
  static int downX, downY, lastDownTime, lastMove;
  static bool down, altClick;
  public static volatile bool active = true;

  public static void Say(string s) { Console.Out.WriteLine(s); Console.Out.Flush(); }

  static bool Terminal(IntPtr w) {
    var sb = new StringBuilder(256);
    GetClassName(w, sb, 256);
    string c = sb.ToString();
    if (c == "ConsoleWindowClass" || c == "CASCADIA_HOSTING_WINDOW_CLASS" || c.StartsWith("mintty") || c == "PuTTY") return true;
    try {
      uint pid; GetWindowThreadProcessId(w, out pid);
      string n = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant();
      if (n == "studynotes" || n == "electron" || n == "windowsterminal" || n == "conhost" || n == "powershell" || n == "pwsh" || n == "cmd") return true;
    } catch { }
    return false;
  }

  // Alt alone would open the menu bar of the app when it is let go: a harmless key in between stops that
  static void Key(ushort vk) {
    var i = new INPUT[2]; i[0].type = 1; i[1].type = 1;
    i[0].ki.vk = vk; i[1].ki.vk = vk; i[1].ki.flags = 2;
    SendInput(2, i, Marshal.SizeOf(typeof(INPUT)));
  }

  static void Window(POINT p) {
    var w = GetAncestor(WindowFromPoint(p), 2);
    if (w == IntPtr.Zero) return;
    RECT r;
    if (DwmGetWindowAttribute(w, 9, out r, Marshal.SizeOf(typeof(RECT))) != 0) GetWindowRect(w, out r);
    Say("window " + r.l + " " + r.t + " " + (r.r - r.l) + " " + (r.b - r.t));
  }

  static void Copy() {
    var w = GetForegroundWindow();
    if (w == IntPtr.Zero || Terminal(w)) return;
    var i = new INPUT[4];
    for (int k = 0; k < 4; k++) i[k].type = 1;
    i[0].ki.vk = 0x11; i[1].ki.vk = 0x43;
    i[2].ki.vk = 0x43; i[2].ki.flags = 2;
    i[3].ki.vk = 0x11; i[3].ki.flags = 2;
    SendInput(4, i, Marshal.SizeOf(typeof(INPUT)));
    Say("copied");
  }

  static IntPtr Proc(int code, IntPtr wParam, IntPtr lParam) {
    if (code >= 0) {
      var m = (MSLL)Marshal.PtrToStructure(lParam, typeof(MSLL));
      bool injected = (m.flags & 1) != 0;
      int msg = wParam.ToInt32();
      if (!injected && msg == WM_RBUTTONUP) lock (rightLock) {
        if (rightClick != null) {
          bool replay = rightClick.Release();
          if (rightClick.Finished) rightClick = null;
          if (replay) System.Threading.ThreadPool.QueueUserWorkItem(_ => ReplayRight());
          return (IntPtr)1;
        }
      }
      if (!injected && active) {
        bool ctrl = (GetAsyncKeyState(0x11) & 0x8000) != 0;
        bool alt = (GetAsyncKeyState(0x12) & 0x8000) != 0;
        if (msg == WM_RBUTTONDOWN && !alt && !ctrl) {
          var click = new RightClickDecision();
          lock (rightLock) { if (rightClick != null) return (IntPtr)1; rightClick = click; }
          var pt = m.pt;
          var window = WindowFromPoint(pt);
          System.Threading.ThreadPool.QueueUserWorkItem(_ => Right(pt, window, click));
          return (IntPtr)1;
        }
        if (msg == WM_LBUTTONDOWN && alt && !ctrl) { altClick = true; Key(0xE8); Window(m.pt); return (IntPtr)1; }
        if (altClick && msg == WM_LBUTTONUP) { altClick = false; return (IntPtr)1; }
        if (msg == WM_LBUTTONDOWN && ctrl) { snipping = true; Say("snip-start " + m.pt.x + " " + m.pt.y); return (IntPtr)1; }
        if (snipping && msg == WM_MOUSEMOVE) { if (Environment.TickCount - lastMove > 15) { lastMove = Environment.TickCount; Say("snip-move " + m.pt.x + " " + m.pt.y); } }
        if (snipping && msg == WM_LBUTTONUP) { snipping = false; Say("snip-end " + m.pt.x + " " + m.pt.y); return (IntPtr)1; }
        if (!snipping && msg == WM_LBUTTONDOWN) {
          bool dbl = Environment.TickCount - lastDownTime < 400 && Math.Abs(m.pt.x - downX) < 6 && Math.Abs(m.pt.y - downY) < 6;
          lastDownTime = Environment.TickCount; downX = m.pt.x; downY = m.pt.y; down = true;
          if (dbl) { var t = new Timer { Interval = 120 }; t.Tick += (s, e) => { t.Stop(); t.Dispose(); Copy(); }; t.Start(); }
        }
        if (!snipping && msg == WM_LBUTTONUP && down) {
          down = false;
          if (Math.Abs(m.pt.x - downX) > 8 || Math.Abs(m.pt.y - downY) > 8) { var t = new Timer { Interval = 80 }; t.Tick += (s, e) => { t.Stop(); t.Dispose(); Copy(); }; t.Start(); }
        }
      }
    }
    return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
  }

  public static void Run() {
    // physical pixels on every monitor, also with different scaling (per-monitor v2; older Windows: system DPI)
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch { SetProcessDPIAware(); }
    keep = Proc;
    if (SetWindowsHookEx(14, keep, GetModuleHandle(null), 0) == IntPtr.Zero)
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    var clipWatch = new ClipWatch();
    var warmTimer = new Timer { Interval = 350 };
    warmTimer.Tick += (s, e) => WarmForeground();
    warmTimer.Start();
    WarmForeground();
    var t = new System.Threading.Thread(() => { string l; while ((l = Console.In.ReadLine()) != null) { if (l == "on") active = true; else if (l == "off") { active = false; snipping = false; down = false; } } Environment.Exit(0); });
    t.IsBackground = true; t.Start();
    Say("ready");
    Application.Run();
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase
if ($env:STUDY_HOOK_CHECK) { [Console]::Out.WriteLine('compiled'); exit 0 }
[StudyHook]::Run()
