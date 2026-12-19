// Classic ES5 compatibility check loaded before app.js in web / Android builds.
// PDF.js legacy 6.x requires Chromium 119+ (Promise.withResolvers and
// ArrayBuffer.prototype.transferToFixedLength). Redirect older browsers to the
// static update page instead of crashing during PDF rendering.
(function () {
  var ok = typeof Promise === 'function'
    && typeof Promise.withResolvers === 'function'
    && typeof ArrayBuffer === 'function'
    && typeof ArrayBuffer.prototype.transferToFixedLength === 'function';
  if (!ok) {
    window.location.replace('webview-update.html');
  }
})();
