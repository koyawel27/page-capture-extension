// Shared helpers for PageCapture test fixtures (plain script, works over http and file://).
// Keep the geometry in sync with fixtures.css and tools/e2e/runner.js.

(function () {
  'use strict';

  var COLORS = ['#e11d48', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];

  /**
   * Builds `count` color bands (496px) each followed by a 4px black sentinel line.
   * Total height: count * 500 px. Sentinel i is centered at start*500 + 498 where
   * `start` is the index of the first band (so appended batches continue the cycle).
   */
  function buildBands(count, start) {
    var first = start || 0;
    var host = document.getElementById('bands');
    for (var i = 0; i < count; i++) {
      var index = first + i;
      var band = document.createElement('div');
      band.className = 'band';
      band.style.height = '496px';
      band.style.background = COLORS[index % COLORS.length];
      var label = document.createElement('div');
      label.className = 'band-label';
      label.textContent = 'Band ' + index;
      band.appendChild(label);
      host.appendChild(band);
      var line = document.createElement('div');
      line.className = 'sentinel';
      host.appendChild(line);
    }
    return count * 500;
  }

  window.__fixtures = { buildBands: buildBands, COLORS: COLORS };
})();
