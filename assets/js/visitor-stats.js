/*
 * Visitor statistics figure for the homepage: (a) Mollweide world map of
 * visitors per country, (b) visits per day over time.
 *
 * Data: assets/data/visitor-stats.json, refreshed daily from GoatCounter by
 * .github/workflows/visitor-stats.yml. Map geometry: assets/data/world-mollweide.json
 * (pre-projected, so no external libraries or CDNs are loaded).
 */
(function () {
  "use strict";
  var root = document.getElementById("vstats");
  if (!root || !window.fetch) return;

  var NS = "http://www.w3.org/2000/svg";
  var DAY = 864e5;
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var WDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  var RAMP = ["#cfeaf3", "#9fd5e6", "#6dbcd4", "#4199b6", "#2b7590", "#1b4f63"].map(hex);

  var state = { range: "all", bin: "week" };
  var geo, data, paths = {}, totals = {}, totalVisits = 0, series = [], t0, lastW = 0;

  var mapEl = root.querySelector(".vstats__map");
  var tsEl = root.querySelector(".vstats__ts");
  var legendEl = root.querySelector(".vstats__legend");
  var summaryEl = root.querySelector(".vstats__summary");
  var tip = root.querySelector(".vstats__tip");

  /* ---------- helpers ---------- */
  function el(name, attrs, parent) {
    var e = document.createElementNS(NS, name);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function hex(c) { return [1, 3, 5].map(function (i) { return parseInt(c.substr(i, 2), 16); }); }
  function ramp(t) {
    t = Math.max(0, Math.min(1, t)) * (RAMP.length - 1);
    var i = Math.min(Math.floor(t), RAMP.length - 2), f = t - i, a = RAMP[i], b = RAMP[i + 1];
    return "rgb(" + a.map(function (v, k) { return Math.round(v + (b[k] - v) * f); }).join(",") + ")";
  }
  function fmt(n) { return Math.round(n).toLocaleString("en-US"); }
  function fmt1(n) { return n >= 10 ? fmt(n) : (Math.round(n * 10) / 10).toString(); }
  function parseDay(s) { var p = s.split("-"); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function D(t) { return new Date(t); }
  function dmy(t) { var d = D(t); return d.getUTCDate() + " " + MON[d.getUTCMonth()] + " " + d.getUTCFullYear(); }
  function monthKey(t) { var d = D(t); return d.getUTCFullYear() + "-" + ("0" + (d.getUTCMonth() + 1)).slice(-2); }
  function firstDay() { return parseDay(data.first_day); }
  function lastDay() { return firstDay() + (data.daily.length - 1) * DAY; }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); }

  /* ---------- tooltip ---------- */
  function showTip(evt, html) {
    tip.innerHTML = html;
    tip.hidden = false;
    var r = root.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    var x = evt.clientX - r.left + 14, y = evt.clientY - r.top - h - 10;
    if (x + w > r.width) x = evt.clientX - r.left - w - 14;
    if (y < 0) y = evt.clientY - r.top + 16;
    tip.style.left = Math.max(0, x) + "px";
    tip.style.top = y + "px";
  }
  function hideTip() { tip.hidden = true; }

  /* ---------- data selection ---------- */
  function rangeStart() {
    if (state.range === "all") return firstDay();
    var last = D(lastDay()), n = +state.range;
    return Math.max(firstDay(), Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - n + 1, 1));
  }
  function binKey(t) {
    var d = D(t);
    if (state.bin === "day") return t;
    if (state.bin === "week") return t - ((d.getUTCDay() + 6) % 7) * DAY; // Monday
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  }
  function binLength(k) {
    if (state.bin === "day") return 1;
    if (state.bin === "week") return 7;
    var d = D(k);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  }
  function makeSeries() {
    var f = firstDay(), bins = [], cur = null;
    for (var i = Math.max(0, Math.round((t0 - f) / DAY)); i < data.daily.length; i++) {
      var t = f + i * DAY, k = binKey(t);
      if (!cur || cur.k !== k) { cur = { k: k, sum: 0, days: 0, a: t }; bins.push(cur); }
      cur.sum += data.daily[i];
      cur.days++;
      cur.b = t + DAY;
    }
    bins.forEach(function (b) { b.v = b.sum / b.days; b.partial = b.days < binLength(b.k); });
    return bins;
  }
  function countryTotals() {
    var from = monthKey(t0), tot = {};
    Object.keys(data.countries || {}).forEach(function (m) {
      if (m < from) return;
      var c = data.countries[m];
      for (var k in c) if (k) tot[k] = (tot[k] || 0) + c[k];
    });
    return tot;
  }

  /* ---------- (a) map ---------- */
  function buildMap() {
    var svg = el("svg", { viewBox: "0 0 " + geo.w + " " + geo.h, role: "img",
      "aria-label": "World map, Mollweide projection, countries shaded by number of visits" }, mapEl);
    el("path", { d: geo.sphere, "class": "vstats__sphere" }, svg);
    el("path", { d: geo.graticule, "class": "vstats__grat" }, svg);
    var g = el("g", {}, svg);
    Object.keys(geo.countries).forEach(function (c) {
      var p = el("path", { d: geo.countries[c].d, "class": "vstats__country" }, g);
      p.__c = c;
      paths[c] = p;
    });
    el("path", { d: geo.sphere, "class": "vstats__outline" }, svg);

    function onMove(e) {
      var c = e.target.__c;
      if (!c) return hideTip();
      if (g.lastChild !== e.target) g.appendChild(e.target); // draw hovered outline on top
      var n = totals[c] || 0;
      showTip(e, "<strong>" + esc(geo.countries[c].n) + "</strong><br>" +
        (n ? fmt(n) + " visit" + (n === 1 ? "" : "s") + " (" + fmt1(100 * n / totalVisits) + "%)" : "no visits"));
    }
    g.addEventListener("mousemove", onMove);
    g.addEventListener("click", onMove);
    svg.addEventListener("mouseleave", hideTip);
  }

  function colorMap() {
    var max = 0;
    for (var k in totals) if (totals[k] > max) max = totals[k];
    var lmax = Math.log(Math.max(max, 2));
    Object.keys(paths).forEach(function (c) {
      var n = totals[c] || 0;
      paths[c].style.fill = n ? ramp(Math.log(n) / lmax) : "";
      paths[c].classList.toggle("vstats__country--zero", !n);
    });
    drawLegend(max);
  }

  function drawLegend(max) {
    legendEl.innerHTML = max ? '<span class="vstats__legend-label">Visits</span>' : "";
    if (!max) return;
    var W = 220, H = 30, x0 = 6, x1 = W - 10, svg = el("svg", { width: W, height: H, viewBox: "0 0 " + W + " " + H, "aria-hidden": "true" }, legendEl);
    var id = "vstats-grad", defs = el("defs", {}, svg), lg = el("linearGradient", { id: id }, defs);
    for (var i = 0; i <= 10; i++) el("stop", { offset: i * 10 + "%", "stop-color": ramp(i / 10) }, lg);
    el("rect", { x: x0, y: 2, width: x1 - x0, height: 9, rx: 2, fill: "url(#" + id + ")" }, svg);
    var lmax = Math.log(Math.max(max, 2)), ticks = [1];
    function lx(v) { return x0 + (x1 - x0) * Math.log(v) / lmax; }
    for (var p = 10; p < max; p *= 10) if (lx(max) - lx(p) > 34) ticks.push(p);
    if (max > 1) ticks.push(max);
    ticks.forEach(function (v) {
      var x = lx(v);
      el("line", { x1: x, x2: x, y1: 11, y2: 14, "class": "vstats__tick" }, svg);
      var t = el("text", { x: x, y: 25, "text-anchor": v === 1 ? "start" : (v === max ? "end" : "middle") }, svg);
      t.textContent = fmt(v);
    });
  }

  /* ---------- (b) time series ---------- */
  function niceStep(x) {
    var p = Math.pow(10, Math.floor(Math.log10(x))), f = x / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
  }

  function xTicks(a, b, maxTicks) {
    var ticks = [], span = (b - a) / DAY, d, t;
    if (span > 75) {
      var steps = [1, 2, 3, 4, 6, 12], months = span / 30.4, step = 12;
      for (var i = 0; i < steps.length; i++) if (months / steps[i] <= maxTicks) { step = steps[i]; break; }
      d = D(a);
      var y = d.getUTCFullYear(), m = d.getUTCMonth() + (d.getUTCDate() > 1 ? 1 : 0);
      for (; (t = Date.UTC(y, m, 1)) < b; m++) {
        var mm = ((m % 12) + 12) % 12;
        if (mm % step) continue;
        var yr = D(t).getUTCFullYear();
        ticks.push({ t: t, label: mm === 0 || !ticks.length ? MON[mm] + " ’" + String(yr).slice(2) : MON[mm] });
      }
    } else {
      var dsteps = [1, 2, 7, 14, 28], ds = 28;
      for (var j = 0; j < dsteps.length; j++) if (span / dsteps[j] <= maxTicks) { ds = dsteps[j]; break; }
      for (t = a; t < b; t += DAY) {
        d = D(t);
        var idx = Math.round((t - a) / DAY);
        if (ds >= 7 ? (d.getUTCDay() !== 1 || (ds === 14 && Math.floor(idx / 7) % 2)) : idx % ds) continue;
        ticks.push({ t: t, label: d.getUTCDate() + " " + MON[d.getUTCMonth()] });
      }
    }
    return ticks;
  }

  function renderTS() {
    var W = tsEl.clientWidth;
    if (!W) return;
    lastW = W;
    tsEl.innerHTML = "";
    if (!series.length) return;
    var H = Math.round(Math.max(150, Math.min(190, W * 0.32)));
    var m = { l: 40, r: 10, t: 10, b: 24 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
    var a = t0, b = lastDay() + DAY;
    var svg = el("svg", { width: W, height: H, viewBox: "0 0 " + W + " " + H, role: "img",
      "aria-label": "Visits per day over time" }, tsEl);
    function X(t) { return m.l + (t - a) / (b - a) * pw; }

    var vmax = 0;
    series.forEach(function (s) { if (s.v > vmax) vmax = s.v; });
    var step = niceStep(Math.max(vmax, 1) / 4), lo = 0, yTicks = [];
    var hi = Math.ceil(Math.max(vmax, 1) * 1.02 / step) * step;
    function Y(v) { return m.t + ph * (1 - v / hi); }
    for (var v = 0; v <= hi + 1e-9; v += step) yTicks.push(v);

    // grid + y labels
    yTicks.forEach(function (v) {
      var y = Y(v);
      el("line", { x1: m.l, x2: W - m.r, y1: y, y2: y, "class": "vstats__grid" }, svg);
      var t = el("text", { x: m.l - 6, y: y + 4, "text-anchor": "end" }, svg);
      t.textContent = v >= 1000 ? fmt(v / 1000) + "k" : fmt(v);
    });
    // x ticks
    xTicks(a, b, Math.max(2, Math.floor(pw / 62))).forEach(function (tk) {
      var x = X(tk.t);
      el("line", { x1: x, x2: x, y1: m.t + ph, y2: m.t + ph + 4, "class": "vstats__tick" }, svg);
      var t = el("text", { x: x, y: H - 6, "text-anchor": "middle" }, svg);
      t.textContent = tk.label;
    });
    el("line", { x1: m.l, x2: W - m.r, y1: m.t + ph, y2: m.t + ph, "class": "vstats__axis" }, svg);

    // step histogram
    var base = Y(lo), line = "", area = "M" + X(series[0].a) + "," + base;
    series.forEach(function (s, i) {
      var xa = X(s.a), xb = X(s.b), y = Y(s.v);
      line += (i ? "L" : "M") + xa.toFixed(1) + "," + y.toFixed(1) + "H" + xb.toFixed(1);
      area += "L" + xa.toFixed(1) + "," + y.toFixed(1) + "H" + xb.toFixed(1);
    });
    area += "L" + X(series[series.length - 1].b) + "," + base + "Z";
    el("path", { d: area, "class": "vstats__area" }, svg);
    el("path", { d: line, "class": "vstats__line" }, svg);

    // hover
    var hl = el("rect", { y: m.t, height: ph, "class": "vstats__hl", visibility: "hidden" }, svg);
    var hit = el("rect", { x: m.l, y: m.t, width: pw, height: ph, fill: "transparent" }, svg);
    function onMove(e) {
      var r = svg.getBoundingClientRect(), t = a + (e.clientX - r.left - m.l) / pw * (b - a), s = null;
      for (var i = 0; i < series.length; i++) if (t >= series[i].a && t < series[i].b) { s = series[i]; break; }
      if (!s) { hl.setAttribute("visibility", "hidden"); return hideTip(); }
      hl.setAttribute("x", X(s.a));
      hl.setAttribute("width", Math.max(1, X(s.b) - X(s.a)));
      hl.setAttribute("visibility", "visible");
      var d = D(s.a), head;
      if (state.bin === "day") head = WDAY[d.getUTCDay()] + " " + dmy(s.a);
      else if (state.bin === "week") head = "Week of " + dmy(s.k);
      else head = MON[d.getUTCMonth()] + " " + d.getUTCFullYear();
      var body = state.bin === "day" ? fmt(s.sum) + " visit" + (s.sum === 1 ? "" : "s")
        : fmt(s.sum) + " visits &middot; " + fmt1(s.v) + "/day" + (s.partial ? " (partial)" : "");
      showTip(e, "<strong>" + head + "</strong><br>" + body);
    }
    hit.addEventListener("mousemove", onMove);
    hit.addEventListener("click", onMove);
    hit.addEventListener("mouseleave", function () { hl.setAttribute("visibility", "hidden"); hideTip(); });
  }

  /* ---------- update ---------- */
  function update() {
    t0 = rangeStart();
    series = makeSeries();
    totals = countryTotals();
    totalVisits = series.reduce(function (s, b) { return s + b.sum; }, 0);
    var nc = Object.keys(totals).filter(function (k) { return geo.countries[k]; }).length;
    summaryEl.innerHTML = "<strong>" + fmt(totalVisits) + "</strong> visits from <strong>" + nc +
      "</strong> countr" + (nc === 1 ? "y" : "ies") + " since " + dmy(t0);
    colorMap();
    renderTS();
  }

  function bindControls() {
    Array.prototype.forEach.call(root.querySelectorAll(".vstats__seg"), function (seg) {
      var key = seg.getAttribute("data-key");
      seg.addEventListener("click", function (e) {
        var btn = e.target.closest("button");
        if (!btn) return;
        state[key] = btn.getAttribute("data-value");
        Array.prototype.forEach.call(seg.querySelectorAll("button"), function (b2) {
          b2.setAttribute("aria-pressed", String(b2 === btn));
        });
        hideTip();
        update();
      });
    });
    if (window.ResizeObserver) {
      new ResizeObserver(function () {
        if (tsEl.clientWidth && tsEl.clientWidth !== lastW) renderTS();
      }).observe(tsEl);
    } else {
      window.addEventListener("resize", renderTS);
    }
    document.addEventListener("click", function (e) { if (!root.contains(e.target)) hideTip(); });
  }

  function fail(msg) {
    root.classList.add("vstats--empty");
    summaryEl.textContent = msg;
  }

  function start() {
    function json(r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); }
    Promise.all([fetch(root.getAttribute("data-map")).then(json), fetch(root.getAttribute("data-stats")).then(json)])
      .then(function (r) {
        geo = r[0];
        data = r[1];
        if (!data.daily || !data.daily.length) return fail("Stats will appear here soon.");
        if (data.mock) root.classList.add("vstats--mock");
        var upd = root.querySelector(".vstats__updated");
        if (upd && data.updated) upd.textContent = dmy(Date.parse(data.updated));
        buildMap();
        bindControls();
        update();
      })
      .catch(function (e) {
        fail(e && e.message === "404" ? "Stats will appear here soon."
          : "Stats are not available right now.");
      });
  }

  // load only when the figure is about to scroll into view
  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) { io.disconnect(); start(); }
    }, { rootMargin: "300px" });
    io.observe(root);
  } else {
    start();
  }
})();
