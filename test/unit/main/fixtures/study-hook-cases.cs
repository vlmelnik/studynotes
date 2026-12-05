public static class StudyHookCases {
  // Reduced Chromium UIA shapes: Document -> Hyperlink -> Group -> Image,
  // with an unrelated image under the same link. Coordinates are physical.
  sealed class Node {
    public System.Windows.Automation.ControlType Type;
    public System.Windows.Rect Bounds;
    public Node Parent, Child, Next;
  }

  static Node Make(System.Windows.Automation.ControlType type, int x, int y, int w, int h) {
    return new Node { Type = type, Bounds = new System.Windows.Rect(x, y, w, h) };
  }

  static Node Find(Node hit, int x, int y) {
    return PictureHit.Find(hit, new System.Windows.Point(x, y), new Rect(0, 0, 800, 600), n => n.Type, n => n.Bounds,
        n => n.Parent, n => n.Child, n => n.Next);
  }

  static void Expect(bool condition, string message) {
    if (!condition) throw new Exception(message);
  }

  public static void Run() {
    var doc = Make(System.Windows.Automation.ControlType.Document, 0, 0, 800, 600);
    var link = Make(System.Windows.Automation.ControlType.Hyperlink, 40, 50, 400, 200);
    var group = Make(System.Windows.Automation.ControlType.Group, 40, 50, 400, 200);
    var other = Make(System.Windows.Automation.ControlType.Image, 40, 50, 30, 30);
    var image = Make(System.Windows.Automation.ControlType.Image, 100, 50, 300, 200);
    var label = Make(System.Windows.Automation.ControlType.Text, 100, 60, 90, 20);
    doc.Child = link; link.Parent = doc; link.Child = group; group.Parent = link;
    group.Child = other; other.Parent = group; other.Next = image; image.Parent = group;
    image.Child = label; label.Parent = image;
    Expect(Find(image, 120, 100) == image, "direct image");
    Expect(Find(link, 120, 100) == image, "image nested under hyperlink");
    Expect(Find(doc, 120, 100) == image, "image under a shallow document hit");
    Expect(Find(label, 120, 70) == null, "an explicit caption hit belongs to the text");
    Expect(Find(doc, 120, 70) == null, "a shallow hit cannot pick an image behind a caption");
    Expect(Find(link, 85, 100) == null, "link padding must open its menu");
    Expect(Find(link, 745, 100) == null, "off-point images are ignored");
    Expect(Find(image, 80, 100) == null, "direct image must cover the point");
    other.Bounds = new Rect(110, 90, 30, 30);
    Expect(Find(link, 120, 100) == null, "two overlapping images are ambiguous");
    other.Type = ControlType.Button;
    Expect(Find(doc, 120, 100) == null, "a video control blocks an underlying image");
    other.Bounds = new Rect(40, 50, 30, 30);
    image.Bounds = new Rect(0, 0, 800, 570);
    Expect(Find(image, 120, 100) == null, "page-sized direct image");
    Expect(Find(doc, 120, 100) == null, "page-sized descendant");
    image.Bounds = new Rect(-1500, 0, 1700, 590);
    Expect(Find(image, 120, 100) == null, "oversized image extending beyond the browser");

    CheckRightButton();
    CheckOutput();
    CheckOutputBacklog();
    CheckWarmup();
  }

  static void CheckRightButton() {
    var button = new RightButton();
    var a = new RightClick(new IntPtr(10), new IntPtr(20), 30, new Point(-1100, 180), new Point(100, 80), 4);
    var b = new RightClick(new IntPtr(11), new IntPtr(21), 31, new Point(400, 200), new Point(12, 14), 0);
    RightClick released, replay;
    Expect(button.Press(a), "intercept A");
    Expect(button.Release(out released) && released == a, "A release goes to A's probe");
    Expect(!button.Press(null), "Ctrl+right-click B passes while A is being classified");
    button.QueueReplay(a);
    Expect(!button.TryReplay(out replay), "hold replay while passed-through B is down");
    Expect(!button.Release(out released), "B's release also passes");
    Expect(button.TryReplay(out replay) && replay == a, "replay only A");
    Expect(!button.TryReplay(out replay), "one replay per intercepted press");
    var messages = new List<string>();
    Expect(a.Replay((hwnd, msg, keys, xy) => {
      messages.Add(hwnd + ":" + msg + ":" + keys + ":" + xy);
      return true;
    }), "posts replay at the saved point even after the pointer moves");
    Expect(string.Join(",", messages) == "10:516:6:5242980,10:517:4:5242980", "original target, point and shift modifier for a complete pair");
    Expect(a.MatchesClientPoint(new Point(100, 80)) && !a.MatchesClientPoint(new Point(100, 79)), "a moved window cannot classify the old screen point");
    var retried = new RightClick(new IntPtr(10), new IntPtr(20), 30, new Point(50, 50), new Point(25, 25), 0);
    Expect(!retried.Replay((hwnd, msg, keys, xy) => msg == 0x204), "temporary post failure after down");
    Expect(retried.Replay((hwnd, msg, keys, xy) => msg == 0x205), "retry posts only the missing up");

    Expect(!StudyHook.CanPost(30, 0x2000, _ => 0x3000), "elevated browser keeps the physical click");
    Expect(!StudyHook.CanPost(30, 0x2000, _ => -1), "unknown browser integrity keeps the physical click");
    Expect(!StudyHook.CanPost(30, -1, _ => 0x2000), "unknown hook integrity keeps the physical click");
    Expect(StudyHook.CanPost(30, 0x2000, _ => 0x2000), "same integrity permits normal interception");
    var injections = 0;
    Func<RightClick, bool> inject = click => {
      injections++;
      Expect(click.ScreenPoint == b.ScreenPoint, "fallback uses the saved screen coordinates");
      return true;
    };
    Expect(b.Replay((hwnd, msg, keys, xy) => false, () => 5, inject) == "right replay injected",
        "failed post falls back to one normal right-click");
    Expect(injections == 1, "one fallback for the pair");
    Expect(b.Replay((hwnd, msg, keys, xy) => false, () => 1816, inject) == null && injections == 1,
        "full destination queue gets one retry");
    Expect(b.Replay((hwnd, msg, keys, xy) => false, () => 1816, inject) == "right replay injected" && injections == 2,
        "persistently full destination queue falls back");

    var desktop = new Rect(-1200, 0, 2400, 900);
    var input = StudyHook.ReplayInput(new Point(-1199, 2), new Point(1199, 899), desktop);
    Expect(Marshal.SizeOf(typeof(StudyHook.INPUT)) == (IntPtr.Size == 8 ? 40 : 28), "native INPUT stride for both mouse and keyboard");
    Expect(input.Length == 4 && input[0].data.mi.dx == 40 && input[0].data.mi.dy == 182 &&
        input[3].data.mi.dx == 65522 && input[3].data.mi.dy == 65499, "absolute moves address pixels on the virtual desktop");
    Expect(input[0].data.mi.flags == 0xc001 && input[1].data.mi.flags == 8 &&
        input[2].data.mi.flags == 16 && input[3].data.mi.flags == 0xc001, "move, down, up, restore");
    foreach (var e in input)
      Expect(!StudyHook.IsPhysicalMouse(0, e.data.mi.extra), "the replay marker bypasses interception");
    Expect(!StudyHook.IsPhysicalMouse(1, IntPtr.Zero) && StudyHook.IsPhysicalMouse(0, IntPtr.Zero),
        "other injected input passes through and real input is still classified");

    Expect(button.Press(a) && button.Release(out released) && released == a, "fast ordinary click A");
    Expect(button.Press(b) && button.Release(out released) && released == b, "fast ordinary click B");
    button.QueueReplay(a);
    button.QueueReplay(b);
    Expect(button.TryReplay(out replay) && replay == a, "first click replays");
    Expect(button.Press(a), "a new press can begin while another replay is queued");
    Expect(!button.TryReplay(out replay), "replay waits during the new press");
    Expect(button.Release(out released) && released == a, "new press owns its release");
    Expect(button.TryReplay(out replay) && replay == b, "second click replays");
    Expect(!button.TryReplay(out replay), "a captured image needs no replay");

    var probe = new PictureProbe();
    var unblock = new System.Threading.ManualResetEventSlim();
    var finished = new System.Threading.ManualResetEventSlim();
    string decision;
    Expect(probe.Read(() => { unblock.Wait(); finished.Set(); return "late image"; }, 20, out decision) == null && decision == "uia timeout", "hung UIA falls back to replay");
    button.QueueReplay(a);
    Expect(button.TryReplay(out replay) && replay == a && !button.TryReplay(out replay), "timeout generates exactly one pair");
    Expect(probe.Read(() => "should not run", 20, out decision) == null && decision == "uia busy", "hung UIA does not start another blocked query");
    unblock.Set();
    Expect(finished.Wait(1000), "release fixture worker");
    var failedProbe = new PictureProbe();
    Expect(failedProbe.Read(() => { throw new InvalidOperationException(); }, 1000, out decision) == null && decision == "uia error InvalidOperationException", "UIA exception falls back to replay");
    button.QueueReplay(b);
    Expect(button.TryReplay(out replay) && replay == b && !button.TryReplay(out replay), "exception generates exactly one pair");
  }

  static void CheckOutput() {
    var output = new HookOutput();
    output.Start("snip-start 0 0");
    string line;
    Expect(output.TryRead(out line) && line == "snip-start 0 0", "writer takes the start before blocking");
    for (int i = 0; i < 1000; i++) output.Move("snip-move " + i);
    output.End("snip-end 1000");
    output.Start("snip-start 10 10");
    output.Move("snip-move 20");
    Expect(output.TryRead(out line) && line == "snip-move 999", "blocked writer sees only the latest pending position");
    Expect(output.TryRead(out line) && line == "snip-end 1000", "end stays after the move");
    Expect(output.TryRead(out line) && line == "snip-start 10 10", "next drag has its own moves");
    Expect(output.TryRead(out line) && line == "snip-move 20", "move belongs to next drag");
    output.Move("snip-move 30");
    Expect(output.TryRead(out line) && line == "snip-move 30", "after consumption a new move is enqueued");
    Expect(!output.TryRead(out line), "no stale moves");
  }

  static void CheckOutputBacklog() {
    var output = new HookOutput();
    for (int i = 0; i < 256; i++) output.Add("uia detail " + i);
    output.Add("clip 1");
    output.Start("snip-start 10 10");
    output.Move("snip-move 20 20");
    output.End("snip-end 30 30");
    var lines = ReadOutput(output);
    Expect(lines.Count == 257 && lines.Contains("clip 1") && lines.Contains("snip-start 10 10") &&
        lines.Contains("snip-move 20 20") && lines.Contains("snip-end 30 30") &&
        lines[256] == "hook output dropped 4 lines", "reserve capacity for useful events and report dropped diagnostics once drained");

    for (int i = 0; i < 256; i++) output.Add("clip " + i);
    output.Add("clip 256");
    lines = ReadOutput(output);
    Expect(string.Join(",", lines) == "clip 256,hook output dropped 256 lines", "overflow coalesces clipboard sequence numbers");

    output.Start("snip-start 0 0");
    string first;
    Expect(output.TryRead(out first) && first == "snip-start 0 0", "the old drag can already be visible");
    for (int i = 0; i < 120; i++) {
      output.Move("snip-move " + i);
      output.End("snip-end " + i);
      output.Start("snip-start " + (i + 1));
    }
    output.Move("snip-move 120");
    output.End("snip-end 120");
    lines = ReadOutput(output);
    Expect(lines.Count == 4 && lines[0] == "snip-start 120" && lines[1] == "snip-move 120" &&
        lines[2] == "snip-end 120" && lines[3] == "hook output dropped 359 lines",
        "a stalled reader gets the latest complete drag");
  }

  static List<string> ReadOutput(HookOutput output) {
    var lines = new List<string>();
    string line;
    while (output.TryRead(out line)) lines.Add(line);
    return lines;
  }

  static void CheckWarmup() {
    var warmup = new BrowserWarmup();
    var a = new IntPtr(1);
    var b = new IntPtr(2);
    int delay;
    warmup.Request(a, 100, "electron");
    Expect(warmup.Next(0, out delay) == null, "skip non-browser Chromium apps");
    warmup.Request(a, 100, "chrome");
    Expect(warmup.Next(0, out delay).Window == a, "warm a Chromium window");
    warmup.Request(b, 100, "chrome");
    warmup.Request(new IntPtr(3), 101, "msedge");
    Expect(warmup.Next(0, out delay) == null, "only one warm-up can run");
    warmup.Complete(false, 10);
    Expect(warmup.Next(10, out delay).Window == new IntPtr(3), "warm the latest queued foreground window");
    warmup.Complete(true, 20);
    Expect(warmup.Next(20, out delay) == null && delay == 0, "a completed warm-up is cached");
    warmup.Request(a, 100, "chrome");
    Expect(warmup.Next(20, out delay) == null && delay > 0, "failed warm-up waits before retrying");
    Expect(warmup.Next(20 + delay, out delay).Window == a, "failure can retry without a new foreground event");
    warmup.Complete(true, 1200);
    warmup.Request(a, 200, "msedge");
    Expect(warmup.Next(1200, out delay).Pid == 200, "reused handle with another PID is a new window");
  }
}
