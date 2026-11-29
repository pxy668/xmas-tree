/* 星愿圣诞 · 照片层（Canvas 2D，适配 ice 系列单文件树）
 * 照片以树上锚点分布，随树自转（复用宿主 project 投影），支持
 * 树形/散开插值、深度排序、命中检测（点击/捏合开照片）。
 * 用法：
 *   const layer = new PhotoLayer();
 *   layer.setPhotos([{id, src, caption}]);
 *   在宿主每帧 draw 后调用 layer.draw(f, 画布ctx)；
 *   点击时 layer.hitTest(x, y, f) 返回 {index, dist}。
 */
(function (global) {
  "use strict";

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
  function loadImage(src, fallback) {
    return new Promise(function (resolve) {
      var img = new Image();
      var done = function (ok) { resolve(ok ? img : null); };
      img.onload = function () { done(true); };
      img.onerror = function () {
        if (fallback) { loadImage(fallback).then(resolve); } else { done(false); }
      };
      img.crossOrigin = "anonymous";
      img.src = src;
    });
  }
  /* 简易 hash，让照片角度/高度带一点随机错落 */
  function hash(str) {
    var h = 2166136261 >>> 0, i;
    for (i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i); h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967295;
  }

  function PhotoLayer() {
    this.items = [];        // {id, img, caption, aspect, anchor:{y,rad,angle}}
    this.screens = [];      // 每帧最新屏幕坐标 {index,x,y,depth,scale,alpha}
    this.spread = 0;        // 0 树上 / 1 散开
    this.targetSpread = 0;
    this.pointer = null;    // {x,y} 0-1 屏，命中检测用
  }

  PhotoLayer.prototype = {
    setPhotos: function (list) {
      var self = this;
      if (!Array.isArray(list)) list = [];
      this.items = [];
      this.screens = [];
      var jobs = list.map(function (p, i) {
        return loadImage(p.src || "", p.fallbackSrc).then(function (img) {
          if (!img) return;
          var a = hash(p.id || String(i));
          self.items.push({
            id: p.id,
            img: img,
            caption: p.caption || "",
            aspect: img.width && img.height ? img.width / img.height : 0.8,
            anchor: {
              y: 0.16 + (i % 5) / 5 * 0.68 + (a - 0.5) * 0.03,
              rad: 0.86 + (a - 0.5) * 0.10,          // 世界半径（树面略探出）
              angle: (i / Math.max(1, list.length)) * Math.PI * 2 + 0.45 + (a - 0.5) * 0.5
            },
            scatter: {
              x: (a - 0.5) * 1.9,
              y: (a - 0.5) * 1.15 - 0.12,
              z: (a - 0.5) * 1.2
            }
          });
        });
      });
      return Promise.all(jobs).then(function () { return self; });
    },

    /* 传入 f（宿主坐标对象，含 yaw/cos/sin/cx/base/r/h/unit）
     * 以及画布 ctx（已设置好 1:1 CSS 像素变换）。 */
    draw: function (f, ctx) {
      var self = this;
      this.spread += (this.targetSpread - this.spread) * 0.09;
      var sp = this.spread;
      var items = this.items, screens = [];
      if (!items.length) { this.screens = screens; return; }

      /* 计算每张照片的屏幕位置与深度 */
      var row = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i], an = it.anchor, sc = it.scatter;
        /* 树形：绕 Y 旋转，角度=树 yaw + 锚点角；散开：偏移 */
        var rz = an.rad * (1 - sp) + (0.5 + sc.x * sp);
        var ry = (an.y * (1 - sp) + (0.5 + sc.y * sp));
        var rz2 = (Math.sin(an.angle) * (1 - sp) * 0.15) + sc.z * sp * 1.1; /* 纵向散开微扰 */
        var x = Math.cos(an.angle) * rz;
        var zz = Math.sin(an.angle) * rz * (1 - sp * 0.6);
        /* 用宿主投影近似：投影函数以世界坐标(x, y, z)输入 */
        var across = x * f.cos + zz * f.sin;
        var depth = zz * f.cos - x * f.sin;
        var px = f.cx + across * f.r * (1 + depth * (0.055 + f.parallax));
        var py = f.base - ry * f.h + depth * f.r * (0.178 + (0.5 - ry) * 0.078 + f.pitch);
        var d = sp > 0.05 ? (depth + 0.55 * Math.sin(an.angle)) : depth;
        var depthScale = 0.82 + 0.18 * clamp(d + 1, 0, 1);
        var alpha = 0.55 + 0.45 * clamp(d + 1, 0, 1);
        var w = 0.155 * f.r * (1 + 0.24 * depthScale) * (1 + sp * 0.55);
        var hh = w / it.aspect;
        row.push({ index: i, it: it, x: px, y: py, w: w, h: hh, depth: depth, scale: depthScale, alpha: alpha, sp: sp });
        screens.push({ index: i, x: px, y: py, depth: depth });
      }
      /* 深度排序：远的先画（深 z 更靠后） */
      row.sort(function (a, b) { return a.depth - b.depth; });

      for (var r = 0; r < row.length; r++) {
        var it2 = row[r];
        var img = it2.it.img;
        /* 背面镜像+淡化的"翻过树"效果 */
        ctx.save();
        ctx.globalAlpha = it2.alpha;
        var mirrored = it2.depth < -0.02;
        var cx = it2.x;
        if (mirrored) {
          ctx.translate(cx, it2.y);
          ctx.scale(-1, 1);
          ctx.translate(-cx, -it2.y);
        }
        /* 金色相框（圆角卡片底） */
        this.drawFrame(ctx, it2.x, it2.y, it2.w, it2.h);
        /* 照片本体（白底 + 图片） */
        ctx.fillStyle = "#f6f1e7";
        ctx.fillRect(it2.x - it2.w / 2 + 2, it2.y - it2.h / 2 + 2, it2.w - 4, it2.h - 4);
        if (img) {
          ctx.drawImage(img, it2.x - it2.w / 2 + 3.5, it2.y - it2.h / 2 + 3.5, it2.w - 7, it2.h - 7);
        }
        /* 玻璃高光 */
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(it2.x - it2.w / 2 + 4, it2.y - it2.h / 2 + 4);
        ctx.lineTo(it2.x - it2.w / 2 + 4, it2.y - it2.h / 2 + 8);
        ctx.stroke();
        ctx.restore();
      }
      this.screens = screens;
      /* 命中检测：外壳通过 setPointer 注入指针像素坐标，
         张掌/捏合手势命中某张照片时调用 hitTest */
      if (this.pointerPx) {
        var pt = this.pointerPx, best = null;
        for (var k = 0; k < screens.length; k++) {
          var s = screens[k];
          var dx = s.x - pt.x, dy = s.y - pt.y;
          var d2 = Math.hypot(dx, dy);
          var item = items[s.index];
          if (!item) continue;
          var cardW = 0.155 * f.r * 1.35;
          if (d2 < cardW && (!best || d2 < best.d)) best = { index: s.index, d: d2 };
        }
        this.hit = best;
      }
    },

    drawFrame: function (ctx, x, y, w, h) {
      ctx.save();
      ctx.shadowColor = "rgba(228,201,142,0.55)";
      ctx.shadowBlur = 12;
      var r = 3;
      ctx.fillStyle = "#b78d39";
      roundRect(ctx, x - w / 2 - 2, y - h / 2 - 2, w + 4, h + 4, r + 1);
      ctx.fill();
      ctx.restore();
    },

    /* 供宿主的 tap/hitTest：输入屏幕像素坐标，返回命中照片 index 或 -1 */
    hitTest: function (px, py, f) {
      var best = null, i;
      for (i = 0; i < this.screens.length; i++) {
        var s = this.screens[i];
        var d = Math.hypot(s.x - px, s.y - py);
        var item = this.items[s.index];
        if (!item) continue;
        var cardW = 0.155 * f.r * 1.5;
        if (d < cardW && (!best || d < best.d)) best = { index: s.index, d: d };
      }
      return best ? best.index : -1;
    },

    /* 手势：张掌散开 / 握拳聚拢 */
    setTargetSpread: function (sp) { this.targetSpread = sp; },

    /* 暴露当前照片屏幕坐标供外部（外壳）手势捏合开照片用 */
    getScreens: function () { return this.screens.slice(); },

    count: function () { return this.items.length; }
  };

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  global.PhotoLayer = PhotoLayer;
  global.loadImage = loadImage;
})(typeof window !== "undefined" ? window : globalThis);