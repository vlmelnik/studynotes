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
    output.Add("snip-start 0 0");
    string line;
    Expect(output.TryRead(out line) && line == "snip-start 0 0", "writer takes the start before blocking");
    for (int i = 0; i < 1000; i++) output.Move("snip-move " + i);
    output.End("snip-end 1000");
    output.Add("snip-start 10 10");
    output.Move("snip-move 20");
    Expect(output.TryRead(out line) && line == "snip-move 999", "blocked writer sees only the latest pending position");
    Expect(output.TryRead(out line) && line == "snip-end 1000", "end stays after the move");
    Expect(output.TryRead(out line) && line == "snip-start 10 10", "next drag has its own moves");
    Expect(output.TryRead(out line) && line == "snip-move 20", "move belongs to next drag");
    output.Move("snip-move 30");
    Expect(output.TryRead(out line) && line == "snip-move 30", "after consumption a new move is enqueued");
    Expect(!output.TryRead(out line), "no stale moves");
  }

  static void CheckWarmup() {
    var warmup = new BrowserWarmup();
    var a = new IntPtr(1);
    var b = new IntPtr(2);
    Expect(!warmup.ShouldWarm(a, 100, "electron"), "skip non-browser Chromium apps");
    Expect(warmup.ShouldWarm(a, 100, "chrome"), "warm a Chromium window");
    Expect(warmup.ShouldWarm(b, 100, "chrome"), "warm another window in the same process");
    Expect(!warmup.ShouldWarm(a, 100, "chrome"), "switching back does not repeat UIA warm-up");
    Expect(warmup.ShouldWarm(a, 200, "msedge"), "reused handle with another PID is a new window");
  }
}
