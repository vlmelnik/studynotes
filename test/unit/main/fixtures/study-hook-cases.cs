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
    return PictureHit.Find(hit, new System.Windows.Point(x, y), n => n.Type, n => n.Bounds,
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
    Expect(Find(image, 120, 80) == image, "direct image");
    Expect(Find(link, 120, 80) == image, "image nested under hyperlink");
    Expect(Find(doc, 120, 80) == image, "image under a shallow document hit");
    Expect(Find(label, 120, 80) == image, "image ancestor");
    Expect(Find(link, 85, 100) == null, "link padding must open its menu");
    Expect(Find(link, 745, 100) == null, "off-point images are ignored");

    var upFirst = new RightClickDecision();
    Expect(!upFirst.Release(), "release waits for the UIA decision");
    Expect(upFirst.Decide(false), "no image after release replays a complete click");
    var decisionFirst = new RightClickDecision();
    Expect(!decisionFirst.Decide(false), "no image before release does not replay early");
    Expect(decisionFirst.Release(), "release now replays exactly one complete click");
    var picture = new RightClickDecision();
    Expect(!picture.Decide(true) && !picture.Release(), "image capture never replays");
  }
}
