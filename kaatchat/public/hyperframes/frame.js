// Writes the composition the editor handed over (same origin) into this page
// while it is still being parsed, so its scripts run in order under this
// page's policy. See frame.html.
(function () {
  var key = new URLSearchParams(location.search).get('k');
  var html = '';
  try {
    html = (parent.__kaatchatHyperframes || {})[key] || '';
  } catch (e) {
    html = '';
  }
  document.write(html || '<p style="font:14px system-ui;color:#888">Nothing to show.</p>');
})();
