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
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Windows.Automation;
using Point = System.Windows.Point;
using Rect = System.Windows.Rect;

internal static class PictureHit {
  internal static T Find<T>(T hit, Point point, Rect window, Func<T, ControlType> type, Func<T, Rect> bounds,
      Func<T, T> parent, Func<T, T> child, Func<T, T> sibling) where T : class {
    if (hit == null || !window.Contains(point)) return null;
    int remaining = 32;
    T image = null;
    if (!Inspect(hit, point, window, 4, ref remaining, ref image, type, bounds, child, sibling)) return null;
    if (image != null) return image;
    // A neutral wrapper can be the hit inside an image. Stop at any control.
    var node = hit;
    for (int i = 0; i < 3 && Container(type(node)); i++) {
      node = parent(node);
      if (node == null) break;
      if (type(node) == ControlType.Image)
        return Inspect(node, point, window, 4, ref remaining, ref image, type, bounds, child, sibling) ? image : null;
    }
    return null;
  }

  static bool Container(ControlType type) {
    return type == ControlType.Document || type == ControlType.Group || type == ControlType.Pane;
  }

  static bool Inspect<T>(T node, Point point, Rect window, int depth, ref int remaining, ref T image,
      Func<T, ControlType> type, Func<T, Rect> bounds, Func<T, T> child, Func<T, T> sibling) where T : class {
    if (--remaining < 0) return false;
    var r = bounds(node);
    if (!r.IsEmpty && !r.Contains(point)) return true;
    var control = type(node);
    var previous = image;
    if (control == ControlType.Image) {
      if (image != null || !Valid(r, point, window)) return false;
      image = node;
    } else if (control != ControlType.Hyperlink && !Container(control)) return false;
    for (var next = child(node); next != null; next = sibling(next)) {
      if (depth == 0 || !Inspect(next, point, window, depth - 1, ref remaining, ref image,
          type, bounds, child, sibling)) return false;
    }
    // A separate link covering the point is an interactive hit of its own.
    return control != ControlType.Hyperlink || image != previous;
  }

  internal static bool Valid(Rect r, Point point, Rect window) {
    if (!r.Contains(point) || r.Width < 16 || r.Height < 16 || double.IsInfinity(r.Width) ||
        double.IsInfinity(r.Height)) return false;
    return r.Width * r.Height <= 0.9 * window.Width * window.Height;
  }
}

internal sealed class RightClick {
  internal readonly IntPtr Target, Window;
  internal readonly uint Pid;
  internal readonly Point ScreenPoint;
  readonly IntPtr coords;
  readonly int keys;
  bool postedDown;

  internal RightClick(IntPtr target, IntPtr window, uint pid, Point screen, Point client, int keys) {
    Target = target; Window = window; Pid = pid; ScreenPoint = screen; this.keys = keys;
    coords = Pack(client);
  }

  static IntPtr Pack(Point client) {
    return new IntPtr(unchecked((int)((uint)(ushort)client.X | ((uint)(ushort)client.Y << 16))));
  }

  internal bool MatchesClientPoint(Point client) { return coords == Pack(client); }

  internal bool Replay(Func<IntPtr, int, IntPtr, IntPtr, bool> post) {
    if (!postedDown) postedDown = post(Target, 0x204, new IntPtr(keys | 2), coords);
    return postedDown && post(Target, 0x205, new IntPtr(keys), coords);
  }
}

internal sealed class RightButton {
  readonly ConcurrentQueue<RightClick> replays = new ConcurrentQueue<RightClick>();
  RightClick pressed;
  bool held;

  // Only the mouse/message thread touches physical press state.
  internal bool Press(RightClick click) {
    if (!held) { held = true; pressed = click; }
    return pressed != null;
  }

  internal bool Release(out RightClick click) {
    click = pressed;
    held = false;
    pressed = null;
    return click != null;
  }

  internal void QueueReplay(RightClick click) { replays.Enqueue(click); }
  internal bool CanReplay { get { return !held; } }

  internal bool TryReplay(out RightClick click) {
    click = null;
    return CanReplay && replays.TryDequeue(out click);
  }
}

internal sealed class PictureProbe {
  Task<string> current;

  internal string Read(Func<string> read, int timeout, out string decision) {
    decision = "uia busy";
    if (current != null && !current.IsCompleted) return null;
    current = Task.Factory.StartNew(read);
    try {
      decision = "uia timeout";
      if (!current.Wait(timeout)) return null;
      var picture = current.Result;
      decision = picture == null ? "no image" : "image";
      return picture;
    } catch (AggregateException e) {
      decision = "uia error " + e.GetBaseException().GetType().Name;
      return null;
    }
  }
}

internal sealed class HookOutput {
  sealed class Entry {
    internal string Line;
    internal Entry(string line) { Line = line; }
  }

  readonly ConcurrentQueue<Entry> lines = new ConcurrentQueue<Entry>();
  readonly AutoResetEvent ready = new AutoResetEvent(false);
  Entry move;

  void Add(Entry entry) { lines.Enqueue(entry); ready.Set(); }
  internal void Add(string line) { Add(new Entry(line)); }

  internal void Move(string line) {
    if (move != null) {
      var previous = Volatile.Read(ref move.Line);
      if (previous != null && Interlocked.CompareExchange(ref move.Line, line, previous) == previous) return;
    }
    move = new Entry(line);
    Add(move);
  }

  internal void End(string line) { move = null; Add(line); }

  internal bool TryRead(out string line) {
    Entry entry;
    line = lines.TryDequeue(out entry) ? Interlocked.Exchange(ref entry.Line, null) : null;
    return line != null;
  }

  internal void Write() {
    while (true) {
      ready.WaitOne();
      string line;
      while (TryRead(out line)) {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
        if (line.StartsWith("snip-move ", StringComparison.Ordinal)) Thread.Sleep(15);
      }
    }
  }
}

internal sealed class HookWorker {
  readonly ConcurrentQueue<Action> work = new ConcurrentQueue<Action>();
  readonly AutoResetEvent ready = new AutoResetEvent(false);
  internal void Queue(Action action) { work.Enqueue(action); ready.Set(); }
  internal void Run() {
    while (true) {
      ready.WaitOne();
      Action action;
      while (work.TryDequeue(out action)) {
        try { action(); } catch (Exception e) { StudyHook.Say("gesture error " + e.GetType().Name); }
      }
    }
  }
}

internal sealed class BrowserWarmup {
  readonly Dictionary<IntPtr, uint> warmed = new Dictionary<IntPtr, uint>();
  internal static bool IsBrowser(string name) {
    return name == "chrome" || name == "msedge" || name == "chromium" || name == "brave" ||
        name == "vivaldi" || name == "opera" || name == "opera_gx";
  }

  internal bool ShouldWarm(IntPtr window, uint pid, string name) {
    uint previous;
    if (!IsBrowser(name) || (warmed.TryGetValue(window, out previous) && previous == pid)) return false;
    warmed[window] = pid;
    return true;
  }
}

// tells StudyNotes when the clipboard changed (no polling of big pictures)
public class ClipWatch : NativeWindow {
  internal const int ReplayMessage = 0x8001;
  [DllImport("user32.dll")] static extern bool AddClipboardFormatListener(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  public ClipWatch() { var cp = new CreateParams(); cp.Parent = new IntPtr(-3); CreateHandle(cp); AddClipboardFormatListener(Handle); }
  protected override void WndProc(ref Message m) {
    if (m.Msg == ReplayMessage) StudyHook.DrainReplay();
    if (m.Msg == 0x031D && StudyHook.active) StudyHook.Say("clip " + GetClipboardSequenceNumber());
    base.WndProc(ref m);
  }
}

public static class StudyHook {
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  delegate bool EnumWindowProc(IntPtr hwnd, IntPtr data);
  delegate void WinEventProc(IntPtr hook, uint type, IntPtr hwnd, int obj, int child, uint thread, uint time);
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct MSLL { public POINT pt; public uint mouseData, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public KEYBDINPUT ki; public uint pad1, pad2; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowProc fn, IntPtr data);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc fn, uint pid, uint thread, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr h, ref POINT point);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr h, int msg, IntPtr w, IntPtr l);

  const int WM_LBUTTONDOWN = 0x201, WM_LBUTTONUP = 0x202, WM_MOUSEMOVE = 0x200, WM_RBUTTONDOWN = 0x204, WM_RBUTTONUP = 0x205;
  static HookProc keep;
  static WinEventProc keepForeground;
  static ClipWatch clipWatch;
  static readonly HookOutput output = new HookOutput();
  static readonly HookWorker actions = new HookWorker(), rightActions = new HookWorker();
  static readonly RightButton rightButton = new RightButton();
  static readonly PictureProbe pictureProbe = new PictureProbe();
  static readonly BrowserWarmup warmup = new BrowserWarmup();
  static volatile Dictionary<IntPtr, uint> browserWindows = new Dictionary<IntPtr, uint>();
  static RightClick pendingReplay;
  static int warmBusy;

  static string ProcessName(uint pid) {
    try { using (var process = Process.GetProcessById((int)pid)) return process.ProcessName.ToLowerInvariant(); }
    catch { return ""; }
  }

  static void RefreshBrowsers() {
    var windows = new Dictionary<IntPtr, uint>();
    var names = new Dictionary<uint, string>();
    var className = new StringBuilder(64);
    EnumWindows((window, data) => {
      if (GetClassName(window, className, className.Capacity) == 0 || className.ToString() != "Chrome_WidgetWin_1") return true;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      string name;
      if (!names.TryGetValue(pid, out name)) names[pid] = name = ProcessName(pid);
      if (BrowserWarmup.IsBrowser(name)) windows[window] = pid;
      return true;
    }, IntPtr.Zero);
    browserWindows = windows;

    // Chromium may publish the page tree only after an accessibility client connects.
    var foreground = GetForegroundWindow();
    uint foregroundPid;
    if (!active || !windows.TryGetValue(foreground, out foregroundPid) || Volatile.Read(ref warmBusy) != 0 ||
        !warmup.ShouldWarm(foreground, foregroundPid, names[foregroundPid])) return;
    Volatile.Write(ref warmBusy, 1);
    ThreadPool.QueueUserWorkItem(_ => {
      try {
        var root = AutomationElement.FromHandle(foreground);
        var focused = foreground == GetForegroundWindow() ? AutomationElement.FocusedElement : null;
        Say("uia warm " + names[foregroundPid] + " " + (root != null && focused != null ? "ok" : "empty"));
      } catch (Exception e) { Say("uia warm error " + e.GetType().Name); }
      finally { Volatile.Write(ref warmBusy, 0); }
    });
  }

  static RightClick BrowserClick(POINT p, bool shift) {
    // The mouse thread owns only a message-only HWND. WindowFromPoint does not
    // send WM_NCHITTEST to windows owned by other threads.
    var target = WindowFromPoint(p);
    var root = GetAncestor(target, 2);
    uint expectedPid, pid;
    if (!browserWindows.TryGetValue(root, out expectedPid)) return null;
    GetWindowThreadProcessId(target, out pid);
    if (pid != expectedPid) return null;
    var client = p;
    RECT bounds;
    if (!ScreenToClient(target, ref client) || !GetClientRect(target, out bounds) ||
        client.x < bounds.l || client.x >= bounds.r || client.y < bounds.t || client.y >= bounds.b) return null;
    return new RightClick(target, root, pid, new Point(p.x, p.y), new Point(client.x, client.y), shift ? 4 : 0);
  }

  static bool OriginalHit(RightClick click, POINT p) {
    uint pid;
    GetWindowThreadProcessId(click.Target, out pid);
    return pid == click.Pid && WindowFromPoint(p) == click.Target &&
        ScreenToClient(click.Target, ref p) && click.MatchesClientPoint(new Point(p.x, p.y));
  }

  static string PictureAt(RightClick click) {
    var pt = click.ScreenPoint;
    var p = new POINT { x = (int)pt.X, y = (int)pt.Y };
    var walker = TreeWalker.RawViewWalker;
    for (int attempt = 1; attempt <= 2; attempt++) {
      if (attempt > 1) Thread.Sleep(150);
      RECT bounds;
      if (!OriginalHit(click, p) || !GetWindowRect(click.Window, out bounds)) return null;
      var hit = AutomationElement.FromPoint(pt);
      var control = hit == null ? null : hit.Current.ControlType;
      Say("uia hit " + attempt + " " + (control == null ? "none" : control.ProgrammaticName));
      // Only retry a missing page tree. An ambiguous hit should keep its menu.
      if (control == null || control == ControlType.Window) continue;
      var window = new Rect(bounds.l, bounds.t, bounds.r - bounds.l, bounds.b - bounds.t);
      var image = PictureHit.Find(hit, pt, window, e => e.Current.ControlType, e => e.Current.BoundingRectangle,
          walker.GetParent, walker.GetFirstChild, walker.GetNextSibling);
      if (image == null || !OriginalHit(click, p)) return null;
      var r = image.Current.BoundingRectangle;
      if (!PictureHit.Valid(r, pt, window)) return null;
      r.Intersect(window);
      return "image " + (int)r.X + " " + (int)r.Y + " " + (int)r.Width + " " + (int)r.Height;
    }
    return null;
  }

  static void WakeReplay() { PostMessage(clipWatch.Handle, ClipWatch.ReplayMessage, IntPtr.Zero, IntPtr.Zero); }

  internal static void DrainReplay() {
    if (!rightButton.CanReplay) return;
    while (pendingReplay != null || rightButton.TryReplay(out pendingReplay)) {
      var click = pendingReplay;
      pendingReplay = null;
      uint pid;
      GetWindowThreadProcessId(click.Target, out pid);
      if (pid != click.Pid || GetAncestor(click.Target, 2) != click.Window) continue;
      // Post to the saved client point without moving the pointer or injecting physical input.
      if (click.Replay(PostMessage)) Say("right replay down+up");
      else if (Marshal.GetLastWin32Error() == 1816) { // the destination queue is full
        pendingReplay = click;
        Task.Delay(15).ContinueWith(_ => WakeReplay());
        return;
      } else Say("right replay could not post");
    }
  }

  static void Right(RightClick click) {
    string decision = "paused";
    var pic = active ? pictureProbe.Read(() => PictureAt(click), 1200, out decision) : null;
    Say("right decision " + decision);
    if (pic != null && active) Say(pic);
    else {
      rightButton.QueueReplay(click);
      WakeReplay();
    }
  }
  static bool snipping;
  static int downX, downY, lastDownTime;
  static bool down, altClick;
  public static volatile bool active = true;

  public static void Say(string s) { output.Add(s); }

  static bool Terminal(IntPtr w) {
    var sb = new StringBuilder(256);
    GetClassName(w, sb, 256);
    string c = sb.ToString();
    if (c == "ConsoleWindowClass" || c == "CASCADIA_HOSTING_WINDOW_CLASS" || c.StartsWith("mintty") || c == "PuTTY") return true;
    uint pid;
    GetWindowThreadProcessId(w, out pid);
    string n = ProcessName(pid);
    return n == "studynotes" || n == "electron" || n == "windowsterminal" || n == "conhost" || n == "powershell" || n == "pwsh" || n == "cmd";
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
    if (!active) return;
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

  static bool KeyDown(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  static void CopyLater(int delay) { Task.Delay(delay).ContinueWith(_ => Copy()); }

  static IntPtr Proc(int code, IntPtr wParam, IntPtr lParam) {
    if (code >= 0) {
      var m = (MSLL)Marshal.PtrToStructure(lParam, typeof(MSLL));
      if ((m.flags & 1) == 0) {
        int msg = wParam.ToInt32();
        if (msg == WM_RBUTTONDOWN) {
          var click = active && !KeyDown(0x11) && !KeyDown(0x12) ? BrowserClick(m.pt, KeyDown(0x10)) : null;
          if (rightButton.Press(click)) return (IntPtr)1;
        } else if (msg == WM_RBUTTONUP) {
          RightClick click;
          bool intercepted = rightButton.Release(out click);
          WakeReplay();
          if (intercepted) { rightActions.Queue(() => Right(click)); return (IntPtr)1; }
        } else if (msg == WM_LBUTTONUP) {
          if (altClick) { altClick = false; return (IntPtr)1; }
          if (snipping) {
            snipping = false;
            output.End("snip-end " + m.pt.x + " " + m.pt.y);
            return (IntPtr)1;
          }
          if (down && active && (Math.Abs(m.pt.x - downX) > 8 || Math.Abs(m.pt.y - downY) > 8))
            actions.Queue(() => CopyLater(80));
          down = false;
        } else if (active && msg == WM_LBUTTONDOWN) {
          bool ctrl = KeyDown(0x11);
          if (!ctrl && KeyDown(0x12)) {
            altClick = true;
            actions.Queue(() => { Key(0xE8); Window(m.pt); });
            return (IntPtr)1;
          }
          if (ctrl) {
            snipping = true;
            Say("snip-start " + m.pt.x + " " + m.pt.y);
            return (IntPtr)1;
          }
          bool dbl = Environment.TickCount - lastDownTime < 400 && Math.Abs(m.pt.x - downX) < 6 && Math.Abs(m.pt.y - downY) < 6;
          lastDownTime = Environment.TickCount; downX = m.pt.x; downY = m.pt.y; down = true;
          if (dbl) actions.Queue(() => CopyLater(120));
        } else if (active && snipping && msg == WM_MOUSEMOVE) {
          output.Move("snip-move " + m.pt.x + " " + m.pt.y);
        }
      }
    }
    return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
  }

  static void StartThread(ThreadStart run) { new Thread(run) { IsBackground = true }.Start(); }

  public static void Run() {
    // physical pixels on every monitor, also with different scaling (per-monitor v2; older Windows: system DPI)
    try { if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) SetProcessDPIAware(); } catch { SetProcessDPIAware(); }
    StartThread(output.Write);
    StartThread(actions.Run);
    StartThread(rightActions.Run);
    clipWatch = new ClipWatch();
    keep = Proc;
    if (SetWindowsHookEx(14, keep, GetModuleHandle(null), 0) == IntPtr.Zero)
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    keepForeground = (hook, type, hwnd, obj, child, thread, time) => actions.Queue(RefreshBrowsers);
    SetWinEventHook(3, 3, IntPtr.Zero, keepForeground, 0, 0, 0); // EVENT_SYSTEM_FOREGROUND, out of context
    actions.Queue(RefreshBrowsers);
    StartThread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        if (line == "on") { active = true; actions.Queue(RefreshBrowsers); }
        else if (line == "off") active = false;
      }
      Environment.Exit(0);
    });
    Say("ready");
    Application.Run();
  }
}
'@
Add-Type -TypeDefinition $code -ReferencedAssemblies System.Windows.Forms, UIAutomationClient, UIAutomationTypes, WindowsBase
if ($env:STUDY_HOOK_CHECK) { [Console]::Out.WriteLine('compiled'); exit 0 }
[StudyHook]::Run()
