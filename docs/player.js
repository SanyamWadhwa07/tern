// Replays an asciicast (v2) recorded with `tern --record` into the hero terminal: the colours, the
// status line and the tern flying over it, at the pace it was recorded (long pauses shortened).
(function () {
  var pre = document.getElementById("screen");
  var again = document.getElementById("again");
  if (!pre) return;
  var still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var events = [];
  var timer = null;
  var lines, cur, style;

  function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function reset() { lines = []; cur = ""; style = { color: "", bold: false, dim: false }; }
  function span(text) {
    var css = [];
    if (style.color) css.push("color:" + style.color);
    var cls = (style.bold ? "b " : "") + (style.dim ? "d" : "");
    if (!css.length && !cls.trim()) return esc(text);
    return '<span' + (cls.trim() ? ' class="' + cls.trim() + '"' : "") + (css.length ? ' style="' + css.join(";") + '"' : "") + ">" + esc(text) + "</span>";
  }
  function sgr(params) {
    var p = params ? params.split(";").map(Number) : [0];
    for (var i = 0; i < p.length; i++) {
      var n = p[i];
      if (n === 0) style = { color: "", bold: false, dim: false };
      else if (n === 1) style.bold = true;
      else if (n === 2) style.dim = true;
      else if (n === 22) { style.bold = false; style.dim = false; }
      else if (n === 39) style.color = "";
      else if (n === 38 && p[i + 1] === 2) { style.color = "rgb(" + p[i + 2] + "," + p[i + 3] + "," + p[i + 4] + ")"; i += 4; }
    }
  }
  function feed(data) {
    var re = /\x1b\[([0-9;]*)([A-Za-z])|\r|\n|[^\x1b\r\n]+/g, m;
    while ((m = re.exec(data))) {
      var t = m[0];
      if (m[2] === "m") sgr(m[1]);
      else if (m[2] === "K") cur = "";
      else if (m[2]) continue;
      else if (t === "\r") cur = "";
      else if (t === "\n") { lines.push(cur); cur = ""; }
      else cur += span(t);
    }
  }
  function paint() {
    pre.innerHTML = lines.concat([cur]).join("\n");
    pre.scrollTop = pre.scrollHeight;
  }
  function play() {
    clearTimeout(timer);
    reset();
    if (still) {
      events.forEach(function (e) { feed(e[2]); });
      return paint();
    }
    // While the model thinks, the recording holds many status-line frames. Show about 1.5 s of
    // each wait (the tern still flies), then skip ahead to the next real output.
    var i = 0, prev = 0, waited = 0;
    (function step() {
      if (i >= events.length) { timer = setTimeout(play, 6000); return; }
      var e = events[i++];
      var wait = Math.min(e[0] - prev, 1.2) * 1000;
      prev = e[0];
      var status = e[2].indexOf("\r\u001b[2K") === 0 && e[2].indexOf("\n") < 0;
      if (status) {
        waited += wait;
        if (waited > 1500) { feed(e[2]); return step(); }
      } else waited = 0;
      timer = setTimeout(function () { feed(e[2]); paint(); step(); }, wait);
    })();
  }
  fetch(pre.getAttribute("data-cast"))
    .then(function (r) { return r.text(); })
    .then(function (text) {
      events = text.trim().split("\n").slice(1).map(function (l) { return JSON.parse(l); }).filter(function (e) { return e[1] === "o"; });
      play();
    })
    .catch(function () { pre.textContent = "The recording could not be loaded."; });
  if (again) again.addEventListener("click", play);

  document.querySelectorAll(".copy").forEach(function (b) {
    b.addEventListener("click", function () {
      var src = b.dataset.copy ? document.getElementById(b.dataset.copy) : b.parentElement.querySelector("pre");
      var text = src.innerText.split("\n").filter(function (l) { return !/^#/.test(l); }).join("\n");
      navigator.clipboard.writeText(text).then(function () {
        b.textContent = "Copied";
        setTimeout(function () { b.textContent = "Copy"; }, 1500);
      });
    });
  });
})();
