/* 星愿圣诞 · 手势控制
 * 从原版 main.js 抽取改编：MediaPipe HandLandmarker 摄像头识别
 * 21 关键点 → 纯函数判定 fist/palm/pinch → 状态稳定器去抖 → 对外回调。
 * 对外接口：window.StarGesture = { start(opts), stop() }
 * opts.onResult({gesture, intent, point{x,y}, pinchAt{x,y}|null, active})
 *   - gesture: 每帧判定 "none"|"fist"|"palm"|"pinch"|"point"
 *   - intent:  稳住 N ms 后确认的意图（null 表示无）
 */
(function (global) {
  "use strict";

  /*** 纯数学工具（与渲染无关）***/
  function dist3(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
  }
  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

  /* 掌心点：腕0 + 四指根部 */
  function palmCenter(lm) {
    var x = 0, y = 0, n = 0;
    for (var i of [0, 5, 9, 13, 17]) { x += lm[i].x; y += lm[i].y; n++; }
    return { x: x / n, y: y / n };
  }

  /* 单手势判定：输入 21 个关键点，输出 {gesture, pinch, pinchRatio, extended} */
  function judgeGesture(lm) {
    if (!lm || lm.length !== 21 || lm.some(function (k) { return !isFinite(k.x) || !isFinite(k.y); })) {
      return { gesture: "none", pinch: false, extended: 0, pinchRatio: 1 };
    }
    var palmW = Math.max(dist3(lm[5], lm[17]), 0.02);
    /* 伸直计数：食指/中指/无名/小指 指尖比指中离腕更远且更张开 */
    var extended = 0;
    for (var idx of [[5, 6, 8], [9, 10, 12], [13, 14, 16], [17, 18, 20]]) {
      var a = idx[0], b = idx[1], tip = idx[2];
      if (dist3(lm[tip], lm[0]) > dist3(lm[b], lm[0]) * 1.06 &&
          dist3(lm[tip], lm[a]) > dist3(lm[b], lm[a]) * 1.28) extended++;
    }
    var pinchRatio = dist3(lm[4], lm[8]) / palmW;      /* 拇指尖-食指尖/掌宽 */
    var midRatio = dist3(lm[8], lm[5]) / palmW;
    var pinch = pinchRatio < 0.34 && (midRatio > .46 || extended >= 2);
    var gesture = pinch ? "pinch" : extended >= 3 ? "palm" : extended === 0 ? "fist" : (extended === 1 ? "point" : "none");
    return { gesture: gesture, pinch: pinch, extended: extended, pinchRatio: pinchRatio };
  }

  /* 状态稳定器：持续 holdMs 才确认 intent，避免抖动。
 * 不同手势可配不同稳定时长（fist/palm 慢一点，pinch 快一点）。 */
  function Stabilizer() {
    this.gesture = null; this.since = 0; this.intent = null;
  }
  Stabilizer.prototype.update = function (gesture, now, holdMs) {
    if (gesture !== this.gesture) { this.gesture = gesture; this.since = now; this.intent = null; }
    else if (!this.intent && now - this.since > (holdMs || 200)) {
      if (gesture !== "none" && gesture !== "point") this.intent = gesture;
    }
    return this.intent;
  };
  Stabilizer.prototype.reset = function () { this.gesture = null; this.since = 0; this.intent = null; };

  var STAR = null;
  /* 平滑滤波器：指数加权 */
  function Smooth() { this.x = null; this.y = null; }
  Smooth.prototype.push = function (x, y) { if (this.x == null) { this.x = x; this.y = y; } else { this.x += (x - this.x) * .42; this.y += (y - this.y) * .42; } return { x: this.x, y: this.y }; };

  function start(opts) {
    if (STAR && STAR.active) return STAR;
    var o = opts || {};
    var frame = o.frame;            /* 覆盖层画布（画手部骨架）*/
    var status = o.status;          /* 状态文本元素 */
    var onResult = o.onResult;
    var linger = o.linger || 320;   /* fist/palm 稳定时长 */
    var pinchLinger = o.pinchLinger || 150;
    var stabilizer = new Stabilizer();
    var smoothPt = new Smooth();
    var video = document.createElement("video");
    video.autoplay = true; video.playsInline = true; video.muted = true;
    var cv = null, cx = null, landmarks = null, last = 0, raf = 0, needStop = false;

    function setStatus(t) { if (status) status.textContent = t; }

    function loop(now) {
      if (needStop) return;
      raf = requestAnimationFrame(loop);
      if (document.hidden || video.readyState < 2) return;
      if (video.currentTime === last || now - last < 45) return;   /* 45ms 节流 */
      last = video.currentTime;
      try {
        var res = STAR.landmarker.detectForVideo(video, now);
        landmarks = res.landmarks || [];
        drawSkeleton();
        var primary = landmarks[0];
        if (!primary) {
          stabilizer.update("none", now, linger);
          smoothPt.x = smoothPt.y = null;
          onResult && onResult({ gesture: "none", intent: null, active: false, point: null });
          return;
        }
        var j = judgeGesture(primary);
        var intent = stabilizer.update(j.gesture, now, j.pinch ? pinchLinger : linger);
        var pt = smoothPt.push(primary[9].x, primary[9].y);   /* 食指根部作指针 */
        onResult && onResult({
          gesture: j.gesture, intent: intent, active: true,
          point: pt,
          pinchAt: j.pinch ? { x: pt.x, y: pt.y } : null,
          extended: j.extended
        });
      } catch (e) {
        if (needStop) return;
        setStatus(e && e.message ? "手势出错：" + e.message : "手势识别暂不可用");
        o.onError && o.onError(e);
        needStop = true;
        stop();
      }
    }

    function drawSkeleton() {
      if (!frame || !landmarks || !landmarks.length) return;
      if (!cv) {
        var r = frame.getBoundingClientRect();
        cv = document.createElement("canvas");
        cv.style.cssText = "position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:999;opacity:.7";
        document.body.appendChild(cv);
        cx = cv.getContext("2d");
      }
      var w = innerWidth, h = innerHeight;
      cx.clearRect(0, 0, w, h);
      var lm = landmarks[0];
      var conn = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
      cx.strokeStyle = "rgba(156,222,255,.75)"; cx.lineWidth = 2;
      for (var i = 0; i < conn.length; i++) {
        var a = lm[conn[i][0]], b = lm[conn[i][1]];
        cx.beginPath(); cx.moveTo(a.x * w, a.y * h); cx.lineTo(b.x * w, b.y * h); cx.stroke();
      }
      cx.fillStyle = "#e8d7af";
      for (var k = 0; k < lm.length; k++) { cx.beginPath(); cx.arc(lm[k].x * w, lm[k].y * h, 3, 0, 7); cx.fill(); }
    }

    function stop() {
      needStop = true;
      if (raf) cancelAnimationFrame(raf);
      if (video.srcObject) { try { video.srcObject.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }
      if (cv && cv.parentNode) cv.parentNode.removeChild(cv);
      if (STAR && STAR.active) { STAR.active = false; }
    }

    /* 启动 */
    return Promise.resolve()
      .then(function () {
        return import("./assets/hand-tracking-REpOc-6x.js");
      })
      .then(function (mod) {
        var FilesetResolver = mod.FilesetResolver, HandLandmarker = mod.HandLandmarker;
        var build = function (p) { return (p || "./").replace(/\/?$/, "/"); };
        var base = "./";   /* vision 资源位于站点根目录 vision/ */
        return Promise.all([
          FilesetResolver.forVisionTasks(build(base) + "vision/wasm"),
          navigator.mediaDevices && navigator.mediaDevices.getUserMedia({
            video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }, audio: false
          })
        ]).then(function (arr) {
          var wasm = arr[0], stream = arr[1];
          video.srcObject = stream;
          return HandLandmarker.createFromOptions(wasm, {
            baseOptions: { modelAssetPath: build(base) + "vision/hand_landmarker.task", delegate: "CPU" },
            runningMode: "VIDEO", numHands: 2,
            minHandDetectionConfidence: .55, minHandPresenceConfidence: .55
          });
        }).then(function (lm) {
          STAR = { active: true, landmarker: lm };
          setStatus("已开启手势魔法 · 把手放进画面");
          return video.play();
        });
      })
      .then(function () {
        raf = requestAnimationFrame(loop);
        return { stop: stop };
      })
      .catch(function (e) {
        setStatus("无法开启摄像头：" + (e && e.message ? e.message : "未知错误"));
        o.onError && o.onError(e);
        stop();
        throw e;
      });
  }

  global.StarGesture = { start: start, judge: judgeGesture };
})(typeof window !== "undefined" ? window : globalThis);