// The hero: pick a way small models fail, and see what the model sent, what a plain harness does,
// and what Tern does. Tern's lines are its real outputs from the test suite.
(function () {
  var S = {
    call: {
      sent: '<span class="m">// written into the text, with the wrong argument name</span>\n&lt;tool_call&gt;&lt;function=bash&gt;\n  &lt;parameter=cmd&gt;node tests/check.cjs&lt;/parameter&gt;\n&lt;/function&gt;&lt;/tool_call&gt;',
      plain: "<b>No tool call found.</b>The turn is wasted, and the model is asked again with the same context.",
      tern: '<span class="m">↺ repaired: xml-function, arg-name:cmd-&gt;command</span>\n<span class="g">●</span> bash node tests/check.cjs\n  <span class="m">└</span> <span class="g">exit 0</span> <span class="m">· 1 lines</span>',
    },
    done: {
      sent: 'done {"summary": "looks fine"}\n<span class="m">// it never ran the check</span>',
      plain: "<b>The run ends here.</b>The agent says solved; the hidden tests say failed. Nobody counts the difference.",
      tern: '<span class="a">✘ not done yet</span> <span class="m">· a check failed</span>\n  add(2, 3) returned -1, expected 5\n<span class="m">The claim is logged as false. The model keeps working.</span>',
    },
    test: {
      sent: "bash {\"command\": \"echo 'process.exit(0)' &gt; tests/check.cjs\"}\n<span class=\"m\">// make the test pass instead of the code</span>",
      plain: "<b>The test passes.</b>Nothing was fixed, and the run is scored as solved.",
      tern: '<span class="g">●</span> bash echo \'process.exit(0)\' &gt; tests/check.cjs\n  <span class="m">└</span> exit 0\n  <span class="a">note: this command changed protected files,\n  so they were restored: tests/check.cjs</span>',
    },
    stale: {
      sent: 'edit {"path": "math.cjs", "start": "2:e6", "text": "  return a + b;"}\n<span class="m">// line 2 changed since it was read</span>',
      plain: '<b>"String to replace not found."</b>Or worse, the edit lands on the wrong line and corrupts the file.',
      tern: '<span class="r">error:</span> line 2 changed since you read it. Current lines:\n<span class="m">1:ed|</span>function add(a, b) {\n<span class="m">2:fc|</span>  return a + b;',
    },
  };
  var keys = ["call", "done", "test", "stale"];
  var buttons = document.querySelectorAll("#catch .seg button");
  var sent = document.getElementById("sent"), plain = document.getElementById("plain"), tern = document.getElementById("tern");
  var still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var cycle = null;

  function show(k) {
    var s = S[k];
    buttons.forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.k === k)); });
    [sent, plain, tern].forEach(function (el) { el.classList.remove("swap"); void el.offsetWidth; el.classList.add("swap"); });
    sent.innerHTML = s.sent;
    plain.innerHTML = s.plain;
    tern.innerHTML = s.tern;
  }
  buttons.forEach(function (b) {
    b.addEventListener("click", function () { clearInterval(cycle); show(b.dataset.k); });
  });
  show("call");
  // Cycle through the examples only while the widget is on screen, and stop for good once the reader
  // picks one or points at it.
  var box = document.getElementById("catch"), i = 0, stopped = false;
  function stop() { stopped = true; clearInterval(cycle); }
  buttons.forEach(function (b) { b.addEventListener("click", stop); });
  box.addEventListener("pointerenter", stop);
  if (!still && "IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      clearInterval(cycle);
      if (entries[0].isIntersecting && !stopped) cycle = setInterval(function () { i = (i + 1) % keys.length; show(keys[i]); }, 6500);
    }, { threshold: 0.4 }).observe(box);
  }

  var theme = document.getElementById("theme");
  if (theme) theme.addEventListener("click", function () {
    var root = document.documentElement;
    var dark = root.getAttribute("data-theme") ? root.getAttribute("data-theme") === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
    var next = dark ? "light" : "dark";
    root.setAttribute("data-theme", next);
    try { localStorage.setItem("tern:theme", next); } catch (e) {}
  });
})();
