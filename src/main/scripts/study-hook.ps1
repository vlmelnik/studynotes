# Study session gestures, all over Windows (low-level mouse hook):
#   Ctrl + drag with the left button  -> a region screenshot (the drag is not
#                                        passed on to the app below)
#   Alt + click on a window           -> that window (its rectangle on screen)
#   right click on a picture          -> that picture (UI Automation; no menu)
#   drag to select / double-click     -> StudyNotes presses Ctrl+C for you, so
#                                        the selection is collected (not in
#                                        terminals, where Ctrl+C stops a program)
# Known limits:
#   Slack, VS Code and Discord handle right-clicks natively. Use their Copy menu
#   to collect pictures through the clipboard.
#   An aria-hidden click-through overlay can still fool the UI Automation image hit.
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
  bool postedDown, retried;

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

  internal string Replay(Func<IntPtr, int, IntPtr, IntPtr, bool> post, Func<int> lastError, Func<RightClick, bool> inject) {
    if (Replay(post)) return "right replay down+up";
    if (lastError() == 1816 && !retried) { retried = true; return null; } // destination queue is full
    return inject(this) ? "right replay injected" : "right replay failed";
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
  const int Capacity = 256;
  enum Kind { Diagnostic, Capture, Ready, Clip, Start, Move, End }

  sealed class Entry {
    internal readonly string Line;
    internal readonly Kind Type;
    internal readonly object Drag;
    internal Entry(string line, Kind type, object drag = null) { Line = line; Type = type; Drag = drag; }
  }

  sealed class Batch {
    internal readonly Entry[] Lines;
    internal readonly long Drops;
    internal readonly bool LatestDragOnly;
    internal Batch(Entry[] lines, long drops, bool latestDragOnly) {
      Lines = lines; Drops = drops; LatestDragOnly = latestDragOnly;
    }
  }

  static readonly Batch empty = new Batch(new Entry[0], 0, false);
  Batch pending = empty;
  readonly AutoResetEvent ready = new AutoResetEvent(false);
  object drag; // only the mouse thread changes the current drag

  internal void Add(string line) {
    var type = Kind.Diagnostic;
    if (line == "ready") type = Kind.Ready;
    else if (line.StartsWith("clip ", StringComparison.Ordinal)) type = Kind.Clip;
    else if (line.StartsWith("image ", StringComparison.Ordinal) || line.StartsWith("window ", StringComparison.Ordinal))
      type = Kind.Capture;
    Add(new Entry(line, type));
  }

  internal void Start(string line) { drag = new object(); Add(new Entry(line, Kind.Start, drag)); }
  internal void Move(string line) { Add(new Entry(line, Kind.Move, drag)); }
  internal void End(string line) { Add(new Entry(line, Kind.End, drag)); drag = null; }

  // Publish a bounded snapshot so blocked stdout cannot hold up producers.
  void Add(Entry entry) {
    while (true) {
      var before = Volatile.Read(ref pending);
      var after = Append(before, entry);
      if (Interlocked.CompareExchange(ref pending, after, before) == before) break;
    }
    ready.Set();
  }

  static Batch Append(Batch before, Entry entry) {
    if (before.Lines.Length == Capacity && entry.Type == Kind.Diagnostic)
      return new Batch(before.Lines, before.Drops + 1, before.LatestDragOnly);
    var lines = new List<Entry>(before.Lines);
    long drops = before.Drops;
    bool latestDragOnly = before.LatestDragOnly;
    if (entry.Type == Kind.Move) {
      int move = lines.FindIndex(line => line.Type == Kind.Move && line.Drag == entry.Drag);
      if (move >= 0) {
        lines[move] = entry;
        return new Batch(lines.ToArray(), drops, latestDragOnly);
      }
    }
    if (latestDragOnly && entry.Type == Kind.Start)
      drops += lines.RemoveAll(line => line.Drag != null);

    if (lines.Count == Capacity) {
      int diagnostic = lines.FindIndex(line => line.Type == Kind.Diagnostic);
      if (diagnostic >= 0) { lines.RemoveAt(diagnostic); drops++; }
    }
    if (lines.Count == Capacity) {
      var latestClip = entry.Type == Kind.Clip ? entry : lines.FindLast(line => line.Type == Kind.Clip);
      drops += lines.RemoveAll(line => line.Type == Kind.Clip && line != latestClip);
    }
    if (lines.Count == Capacity) {
      var lastDrag = lines.FindLast(line => line.Drag != null);
      var latestDrag = entry.Drag ?? (lastDrag == null ? null : lastDrag.Drag);
      int removed = lines.RemoveAll(line => line.Drag != null && line.Drag != latestDrag);
      drops += removed;
      latestDragOnly |= removed != 0;
    }
    if (lines.Count == Capacity) {
      // Protect the clipboard signal, latest drag and readiness when captures fill the queue.
      int capture = lines.FindIndex(line => line.Type == Kind.Capture);
      lines.RemoveAt(capture);
      drops++;
    }
    lines.Add(entry);
    return new Batch(lines.ToArray(), drops, latestDragOnly);
  }

  internal bool TryRead(out string line) {
    while (true) {
      var before = Volatile.Read(ref pending);
      if (before.Lines.Length == 0) {
        if (Interlocked.CompareExchange(ref pending, empty, before) != before) continue;
        line = before.Drops == 0 ? null : "hook output dropped " + before.Drops + " lines";
        return line != null;
      }
      var rest = new Entry[before.Lines.Length - 1];
      Array.Copy(before.Lines, 1, rest, 0, rest.Length);
      var after = new Batch(rest, before.Drops, before.LatestDragOnly);
      if (Interlocked.CompareExchange(ref pending, after, before) == before) {
        line = before.Lines[0].Line;
        return true;
      }
    }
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
  internal sealed class Browser {
    internal readonly IntPtr Window;
    internal readonly uint Pid;
    internal readonly string Name;
    internal bool Warmed;
    internal long RetryAt;

    internal Browser(IntPtr window, uint pid, string name) { Window = window; Pid = pid; Name = name; }
  }

  // Only the actions thread reads or changes scheduling state.
  readonly Dictionary<IntPtr, Browser> browsers = new Dictionary<IntPtr, Browser>();
  Browser latest, running;

  internal static bool IsBrowser(string name) {
    return name == "chrome" || name == "msedge" || name == "chromium" || name == "brave" ||
        name == "vivaldi" || name == "opera" || name == "opera_gx";
  }

  internal void Request(IntPtr window, uint pid, string name) {
    latest = null;
    if (!IsBrowser(name)) return;
    if (!browsers.TryGetValue(window, out latest) || latest.Pid != pid)
      browsers[window] = latest = new Browser(window, pid, name);
  }

  internal Browser Next(long now, out int delay) {
    delay = 0;
    if (running != null || latest == null || latest.Warmed) return null;
    if (now < latest.RetryAt) { delay = (int)(latest.RetryAt - now); return null; }
    return running = latest;
  }

  internal void Complete(bool success, long now) {
    running.Warmed = success;
    if (!success) running.RetryAt = now + 1000;
    running = null;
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
  [StructLayout(LayoutKind.Sequential)] internal struct INPUT { public uint type; public INPUTDATA data; }
  [StructLayout(LayoutKind.Explicit)] internal struct INPUTDATA {
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public MOUSEINPUT mi;
  }
  [StructLayout(LayoutKind.Sequential)] internal struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] internal struct MOUSEINPUT { public int dx, dy; public uint mouseData, flags, time; public IntPtr extra; }
  [DllImport("user32.dll", SetLastError = true)] static extern IntPtr SetWindowsHookEx(int id, HookProc fn, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowProc fn, IntPtr data);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc fn, uint pid, uint thread, uint flags);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int type, IntPtr buffer, int size, out int required);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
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
  static readonly Stopwatch warmClock = Stopwatch.StartNew();
  static readonly IntPtr replayMarker = new IntPtr(0x534E5250);
  static volatile Dictionary<IntPtr, uint> browserWindows = new Dictionary<IntPtr, uint>();
  static RightClick pendingReplay;
  static bool warmRetryScheduled;
  static int ownIntegrity = -1;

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
    if (windows.TryGetValue(foreground, out foregroundPid)) warmup.Request(foreground, foregroundPid, names[foregroundPid]);
    else warmup.Request(IntPtr.Zero, 0, "");
    PumpWarmup();
  }

  static void PumpWarmup() {
    if (!active) return;
    int delay;
    var browser = warmup.Next(warmClock.ElapsedMilliseconds, out delay);
    if (browser == null) {
      if (delay > 0 && !warmRetryScheduled) {
        warmRetryScheduled = true;
        Task.Delay(delay).ContinueWith(_ => actions.Queue(() => { warmRetryScheduled = false; PumpWarmup(); }));
      }
      return;
    }
    ThreadPool.QueueUserWorkItem(_ => {
      bool success = false;
      try {
        uint pid;
        GetWindowThreadProcessId(browser.Window, out pid);
        if (pid == browser.Pid && browser.Window == GetForegroundWindow()) {
          var root = AutomationElement.FromHandle(browser.Window);
          var focused = browser.Window == GetForegroundWindow() ? AutomationElement.FocusedElement : null;
          success = root != null && focused != null && browser.Window == GetForegroundWindow();
        }
        Say("uia warm " + browser.Name + " " + (success ? "ok" : "empty"));
      } catch (Exception e) { Say("uia warm error " + e.GetType().Name); }
      finally {
        actions.Queue(() => {
          warmup.Complete(success, warmClock.ElapsedMilliseconds);
          PumpWarmup();
        });
      }
    });
  }

  static int ProcessIntegrity(IntPtr process) {
    const uint TokenQuery = 8;
    const int TokenIntegrityLevel = 25;
    IntPtr token;
    if (!OpenProcessToken(process, TokenQuery, out token)) return -1;
    try {
      int size;
      GetTokenInformation(token, TokenIntegrityLevel, IntPtr.Zero, 0, out size);
      if (size <= 0) return -1;
      var buffer = Marshal.AllocHGlobal(size);
      try {
        if (!GetTokenInformation(token, TokenIntegrityLevel, buffer, size, out size)) return -1;
        var sid = Marshal.ReadIntPtr(buffer); // TOKEN_MANDATORY_LABEL starts with the SID pointer.
        int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
        return count == 0 ? -1 : Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
      } finally { Marshal.FreeHGlobal(buffer); }
    } finally { CloseHandle(token); }
  }

  static int BrowserIntegrity(uint pid) {
    const uint ProcessQueryLimitedInformation = 0x1000;
    var process = OpenProcess(ProcessQueryLimitedInformation, false, pid);
    if (process == IntPtr.Zero) return -1;
    try { return ProcessIntegrity(process); }
    finally { CloseHandle(process); }
  }

  internal static bool CanPost(uint pid, int sender, Func<uint, int> readIntegrity) {
    if (pid == 0 || sender < 0) return false;
    int target = readIntegrity(pid);
    return target >= 0 && target <= sender;
  }

  static RightClick BrowserClick(POINT p, bool shift) {
    // The mouse thread owns only a message-only HWND. WindowFromPoint does not
    // send WM_NCHITTEST to windows owned by other threads.
    var target = WindowFromPoint(p);
    var root = GetAncestor(target, 2);
    uint expectedPid, pid;
    if (!browserWindows.TryGetValue(root, out expectedPid)) return null;
    GetWindowThreadProcessId(target, out pid);
    if (pid != expectedPid || !CanPost(pid, ownIntegrity, BrowserIntegrity)) return null;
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

  static INPUT ReplayMouse(uint flags, int x = 0, int y = 0) {
    return new INPUT { data = new INPUTDATA { mi = new MOUSEINPUT { dx = x, dy = y, flags = flags, extra = replayMarker } } };
  }

  static INPUT ReplayMove(Point point, Rect desktop) {
    // Aim at the center of the normalized interval for each physical pixel.
    int x = (int)(((point.X - desktop.X) * 65536 + 32768) / desktop.Width);
    int y = (int)(((point.Y - desktop.Y) * 65536 + 32768) / desktop.Height);
    return ReplayMouse(0xc001, x, y); // MOVE | ABSOLUTE | VIRTUALDESK
  }

  internal static INPUT[] ReplayInput(Point point, Point cursor, Rect desktop) {
    return new[] { ReplayMove(point, desktop), ReplayMouse(8), ReplayMouse(16), ReplayMove(cursor, desktop) };
  }

  static bool InjectReplay(RightClick click) {
    var point = click.ScreenPoint;
    var p = new POINT { x = (int)point.X, y = (int)point.Y };
    POINT cursor;
    int width = GetSystemMetrics(78), height = GetSystemMetrics(79);
    if (width <= 0 || height <= 0 || !GetCursorPos(out cursor) ||
        !CanPost(click.Pid, ownIntegrity, BrowserIntegrity) || !OriginalHit(click, p)) return false;
    var desktop = new Rect(GetSystemMetrics(76), GetSystemMetrics(77), width, height);
    var input = ReplayInput(point, new Point(cursor.x, cursor.y), desktop);
    int size = Marshal.SizeOf(typeof(INPUT));
    uint sent = SendInput((uint)input.Length, input, size);
    if (sent == 2) sent += SendInput(2, new[] { input[2], input[3] }, size); // release a partially sent click
    return sent >= 3;
  }

  internal static void DrainReplay() {
    if (!rightButton.CanReplay) return;
    while (pendingReplay != null || rightButton.TryReplay(out pendingReplay)) {
      var click = pendingReplay;
      pendingReplay = null;
      uint pid;
      GetWindowThreadProcessId(click.Target, out pid);
      if (pid != click.Pid || GetAncestor(click.Target, 2) != click.Window) continue;
      // Prefer posting to the saved client point. The message thread holds no lock during fallback.
      var decision = click.Replay(PostMessage, Marshal.GetLastWin32Error, InjectReplay);
      if (decision == null) {
        pendingReplay = click;
        Task.Delay(15).ContinueWith(_ => WakeReplay());
        return;
      }
      Say(decision);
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
    i[0].data.ki.vk = vk; i[1].data.ki.vk = vk; i[1].data.ki.flags = 2;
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
    i[0].data.ki.vk = 0x11; i[1].data.ki.vk = 0x43;
    i[2].data.ki.vk = 0x43; i[2].data.ki.flags = 2;
    i[3].data.ki.vk = 0x11; i[3].data.ki.flags = 2;
    SendInput(4, i, Marshal.SizeOf(typeof(INPUT)));
    Say("copied");
  }

  static bool KeyDown(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  static void CopyLater(int delay) { Task.Delay(delay).ContinueWith(_ => Copy()); }

  internal static bool IsPhysicalMouse(uint flags, IntPtr extra) { return (flags & 1) == 0 && extra != replayMarker; }

  static IntPtr Proc(int code, IntPtr wParam, IntPtr lParam) {
    if (code >= 0) {
      var m = (MSLL)Marshal.PtrToStructure(lParam, typeof(MSLL));
      if (IsPhysicalMouse(m.flags, m.extra)) {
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
            output.Start("snip-start " + m.pt.x + " " + m.pt.y);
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
    ownIntegrity = ProcessIntegrity(GetCurrentProcess());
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
