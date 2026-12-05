# Android ink test (StudyNotes 2.0, phase 5b)

A small Capacitor app that measures, inside the Android WebView, what the
StudyNotes 2.0 port depends on:

- **Ink:** how late pen events reach the page, points per second, the
  low-latency (`desynchronized`) canvas, predicted points, pressure levels,
  tilt, hover, the pen button and eraser, and palm touches while writing.
- **PDF:** pdf.js opens a large PDF (a file from the device, or a generated
  600-page one): load time, page render time, JS heap.

"Copy report" puts all numbers on the clipboard as JSON.

The APK is built by `.github/workflows/android-spike.yml` (Actions → "Android
ink test APK" → artifact). It is a debug build: allow installing from unknown
sources. Locally: `npm ci && node build.js && npm run android`, then open
`android/` in Android Studio.
